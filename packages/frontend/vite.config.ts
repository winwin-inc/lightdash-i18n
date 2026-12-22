import { sentryVitePlugin } from '@sentry/vite-plugin';
import reactPlugin from '@vitejs/plugin-react';
import * as http from 'node:http';
import * as https from 'node:https';
import * as path from 'path';
import { compression } from 'vite-plugin-compression2';
// @ts-expect-error: types for @vitejs/plugin-legacy are not resolved under our TS moduleResolution, but runtime usage is valid
import legacy from '@vitejs/plugin-legacy';
import { loadEnv, type Plugin } from 'vite';
import monacoEditorPlugin from 'vite-plugin-monaco-editor';
import svgrPlugin from 'vite-plugin-svgr';
import { defineConfig } from 'vitest/config';

// Load environment variables from .env files
// Use __dirname to ensure we load from packages/frontend directory
// Empty prefix '' loads all variables including VITE_ prefixed ones
const env = loadEnv(process.env.NODE_ENV || 'development', __dirname, '');
// Merge with process.env for non-VITE_ prefixed vars (like FE_PORT, PORT)
const mergedEnv = { ...process.env, ...env };

const FE_PORT = mergedEnv.FE_PORT ? parseInt(mergedEnv.FE_PORT) : 3000;
const BE_PORT = mergedEnv.PORT ? parseInt(mergedEnv.PORT) : 8080;

// Proxy target for API requests
// If VITE_PROXY_TARGET is set, proxy API requests to that target
// Otherwise, use local backend (default behavior)
const PROXY_TARGET = env.VITE_PROXY_TARGET || `http://localhost:${BE_PORT}`;

// Log proxy configuration in development
if (process.env.NODE_ENV === 'development') {
    console.log(
        `[Vite Proxy] API requests will be proxied to: ${PROXY_TARGET}`,
    );
    if (env.VITE_PROXY_TARGET) {
        console.log(`[Vite Proxy] Using remote backend: ${PROXY_TARGET}`);
        console.log(
            `[Vite Proxy] Make sure you have logged in to ${PROXY_TARGET} in your browser`,
        );
    } else {
        console.log(`[Vite Proxy] Using local backend: ${PROXY_TARGET}`);
    }
}

// ---------------------------------------------------------------------------
// 远程后端的连接复用（仅 dev server + 远程目标生效）
//
// 办公网到线上后端新建 TCP 连接经常丢首个 SYN：要等 1~11 秒重传，甚至 21 秒超时。
// 首屏会并发几十个 API 请求，不复用连接时每个并发请求都要新建一条，首屏被 SYN
// 重传拖慢；代理连接失败还会变成 5xx，前端显示成「图表加载失败」。
//
// 处理：所有代理共用一个 keep-alive 连接池，启动即预热、活跃期间定时探测，请求
// 优先走已经建好的连接。探测只打 /api/v1/health，并且只在最近有代理流量的
// 时间窗口内进行，开发服务器挂着不动时不会持续打扰线上。
// ---------------------------------------------------------------------------
const proxyTargetUrl = new URL(PROXY_TARGET);
const isRemoteProxyTarget = !['localhost', '127.0.0.1'].includes(
    proxyTargetUrl.hostname,
);
const isHttpsProxyTarget = proxyTargetUrl.protocol === 'https:';
const isDevServer =
    process.env.NODE_ENV === 'development' && process.env.VITEST !== 'true';

/** 预热连接数：与浏览器对同一主机的 HTTP/1.1 并发上限一致，首屏并发请求都有现成连接可用 */
const PROXY_WARM_SOCKETS = 6;
/**
 * 空闲连接保留时长，要短于线上负载均衡的断连时间（约 15 秒）：由连接池先丢弃空闲连接，
 * 避免把请求发到服务端刚关掉的连接上。保活探测每 10 秒用一遍连接，池里的连接不会被它回收。
 */
const PROXY_SOCKET_IDLE_MS = 12_000;
/** 代理请求建连超时：丢包时 SYN 重传要等很久，超时就报错，不让请求无限挂着 */
const PROXY_CONNECT_TIMEOUT_MS = 8_000;
/** 代理请求响应超时（连上之后没有任何响应数据）：复用的连接可能已被对端悄悄关掉 */
const PROXY_RESPONSE_TIMEOUT_MS = 180_000;
/** 探测间隔：要短于常见负载均衡的空闲断连时间（15 秒左右） */
const PROXY_KEEPALIVE_INTERVAL_MS = 10_000;
/** 最近一次代理请求之后的这段时间内持续探测 */
const PROXY_ACTIVE_WINDOW_MS = 5 * 60_000;
/** 单次保活探测的建连超时：超时就换个端口重来，比干等 SYN 重传快 */
const PROXY_WARMUP_CONNECT_TIMEOUT_MS = 3_000;

const RemoteProxyAgent = isHttpsProxyTarget ? https.Agent : http.Agent;
const remoteProxyAgent =
    isDevServer && isRemoteProxyTarget
        ? new RemoteProxyAgent({
              keepAlive: true,
              keepAliveMsecs: 15_000,
              timeout: PROXY_SOCKET_IDLE_MS,
              // 与连接池同宽：浏览器对同一主机最多 6 个并发，单标签页的请求全部复用现成连接；
              // 多出来的请求排队等（保活探测正在占用连接时，新建连接只会撞上丢包）。
              // 个别连接卡死由请求超时兜底释放，不会一直占着名额。
              maxSockets: PROXY_WARM_SOCKETS,
              maxFreeSockets: PROXY_WARM_SOCKETS,
          })
        : undefined;

/** 最近一次经过代理的请求时间。启动时记为「现在」：首次打开页面时连接已经预热好 */
let lastProxyRequestAt = Date.now();
const markProxyRequest = () => {
    lastProxyRequestAt = Date.now();
};

/**
 * 给每个代理请求加上超时：建连阶段和连上之后分别计时。超时就销毁请求（走代理的 error → 5xx），
 * 图表会显示加载失败，而不是一直转圈。
 */
const armProxyRequest = (proxyReq: http.ClientRequest): void => {
    markProxyRequest();
    // 连上之后没有任何响应数据：用请求级超时，Node 挂到连接上并在请求结束时自行清理，
    // 不在连接池里复用的连接上累积监听器
    proxyReq.setTimeout(PROXY_RESPONSE_TIMEOUT_MS, () => {
        proxyReq.destroy(new Error('proxy request timed out (no response)'));
    });
    // 建连阶段（只有新建的连接会经过这里）：一个定时器就够
    proxyReq.on('socket', (socket) => {
        if (!socket.connecting) return;
        const connectTimer = setTimeout(() => {
            proxyReq.destroy(
                new Error(
                    'proxy connect timeout (network is dropping connections)',
                ),
            );
        }, PROXY_CONNECT_TIMEOUT_MS);
        connectTimer.unref();
        socket.once('connect', () => clearTimeout(connectTimer));
    });
};

const countFreeProxySockets = (): number =>
    remoteProxyAgent
        ? Object.values(remoteProxyAgent.freeSockets).reduce(
              (total, sockets) => total + sockets.length,
              0,
          )
        : 0;

/** 发一次探测请求。成功、失败、超时都会结束，不抛错 */
const pingRemoteProxyTarget = (): Promise<void> => {
    if (!remoteProxyAgent) return Promise.resolve();
    const pingClient = isHttpsProxyTarget ? https : http;
    return new Promise<void>((resolve) => {
        const request = pingClient.get(
            new URL('/api/v1/health', proxyTargetUrl),
            {
                agent: remoteProxyAgent,
                // 与下面代理配置的 secure: false 保持一致：自签证书的远程目标也能预热
                ...(isHttpsProxyTarget ? { rejectUnauthorized: false } : {}),
            },
            (response) => {
                response.on('error', () => undefined);
                response.resume();
            },
        );
        const connectTimeout = setTimeout(() => {
            request.destroy(new Error('proxy keepalive: connect timeout'));
        }, PROXY_WARMUP_CONNECT_TIMEOUT_MS);
        request.on('error', () => undefined); // 这一条没建上：下一轮再试
        request.on('close', () => {
            clearTimeout(connectTimeout);
            resolve();
        });
    });
};

let proxyPoolReadyLogged = false;
/** 把连接池补满并逐条用一遍：已有的空闲连接也要在负载均衡断开前用一次，否则下一轮就失效 */
const warmRemoteProxySockets = async (): Promise<void> => {
    if (!remoteProxyAgent) return;
    for (let attempt = 0; attempt < 4; attempt += 1) {
        await Promise.all(
            Array.from({ length: PROXY_WARM_SOCKETS }, () =>
                pingRemoteProxyTarget(),
            ),
        );
        const free = countFreeProxySockets();
        if (free >= PROXY_WARM_SOCKETS) {
            if (!proxyPoolReadyLogged) {
                proxyPoolReadyLogged = true;
                console.log(
                    `[Vite Proxy] keep-alive pool ready: ${free} connections to ${PROXY_TARGET}`,
                );
            }
            return;
        }
    }
    console.warn(
        `[Vite Proxy] keep-alive pool partially warmed: ${countFreeProxySockets()}/${PROXY_WARM_SOCKETS} connections (network is dropping new connections)`,
    );
};

const remoteProxyKeepAlivePlugin: Plugin | null = remoteProxyAgent
    ? {
          name: 'lightdash-remote-proxy-keepalive',
          configureServer(server) {
              // 启动即预热：首次打开页面时不用现建连接
              void warmRemoteProxySockets();
              const timer = setInterval(() => {
                  if (
                      Date.now() - lastProxyRequestAt >
                      PROXY_ACTIVE_WINDOW_MS
                  ) {
                      return;
                  }
                  void warmRemoteProxySockets();
              }, PROXY_KEEPALIVE_INTERVAL_MS);
              timer.unref();
              server.httpServer?.once('close', () => {
                  clearInterval(timer);
                  remoteProxyAgent?.destroy();
              });
          },
      }
    : null;

/**
 * Rewrite Set-Cookie headers for dev proxy: remove HttpOnly/Secure, set Domain=localhost.
 * Only used when proxying to a remote backend (not localhost). Does not affect production/CDN.
 */
function rewriteSetCookieForLocalhost(
    setCookieHeaders: string[] | undefined,
    proxyTarget: string,
): string[] | undefined {
    if (!setCookieHeaders || proxyTarget.includes('localhost')) {
        return undefined;
    }
    return setCookieHeaders.map((cookie: string) => {
        let modified = cookie.replace(/;\s*HttpOnly/gi, '');
        modified = modified.replace(/;\s*Secure/gi, '');
        if (!modified.includes('Domain=')) {
            modified += '; Domain=localhost';
        } else {
            modified = modified.replace(/Domain=[^;]+/gi, 'Domain=localhost');
        }
        if (!modified.includes('Path=')) {
            modified += '; Path=/';
        } else {
            modified = modified.replace(/Path=[^;]+/gi, 'Path=/');
        }
        if (!modified.includes('SameSite=')) {
            modified += '; SameSite=Lax';
        }
        return modified;
    });
}

// 始终使用 base: '/'，避免把 CDN 前缀打进 JS bundle。
// 否则 dashboards/embed 等运行时用 import.meta.env.BASE_URL 请求资源时会带上 /msy-x/static/version/，
// 对当前 origin 发请求，出现「有问题的前缀」。CDN 路径由后端在返回 HTML 时重写 + 上传脚本在 OSS 上的目录保证即可。
export default defineConfig({
    base: '/',
    publicDir: 'public',
    define: {
        __APP_VERSION__: JSON.stringify(process.env.npm_package_version),
        REACT_QUERY_DEVTOOLS_ENABLED:
            process.env.REACT_QUERY_DEVTOOLS_ENABLED ?? true,
    },
    plugins: [
        svgrPlugin(),
        ...(remoteProxyKeepAlivePlugin ? [remoteProxyKeepAlivePlugin] : []),
        reactPlugin(),
        legacy({
            targets: ['defaults', 'not IE 11'],
            modernPolyfills: true,
        }),
        compression({
            include: [/\.(js)$/, /\.(css)$/],
            filename: '[path][base].gzip',
        }),
        monacoEditorPlugin({
            forceBuildCDN: true,
            languageWorkers: ['json'],
        }),
        sentryVitePlugin({
            org: 'lightdash',
            project: 'lightdash-frontend',
            authToken: process.env.SENTRY_AUTH_TOKEN,
            release: {
                name: process.env.SENTRY_RELEASE_VERSION,
                inject: true,
            },
            // Sourcemaps are already uploaded by the Sentry CLI
            sourcemaps: {
                disable: true,
            },
        }),
    ],
    // Use default PostCSS pipeline (postcss.config.cjs + postcss-preset-mantine)
    // so @mixin light/dark expand correctly. lightningcss does not understand
    // those mixins and silently breaks dark-mode CSS Modules.
    optimizeDeps: {
        exclude: ['@lightdash/common'],
        // 预先构建 vega / vega-lite：
        // 它们只在懒加载的图表渲染 / transform 复算里用到，
        // 不预先构建的话，dev server 首次命中这些 import 时会
        // 提示 "new dependencies optimized" 并触发整页 reload。
        include: ['vega', 'vega-lite'],
        esbuildOptions: {
            // 降低到 ES2017 以避免命名捕获组等 ES2018 特性在旧浏览器中报错
            target: 'es2017',
        },
    },
    esbuild: {
        // 降低到 ES2017 以避免正则表达式命名捕获组等 ES2018 特性在旧浏览器中报错
        target: 'es2017',
    },
    resolve: {
        alias: {
            // Always bundle formula from source: its CJS dist is not reliably
            // tree-shaken/named-exported by Rollup in production vite builds
            // ("listFunctions is not exported by ../formula/dist/index.js").
            '@lightdash/formula': path.resolve(
                __dirname,
                '../formula/src/index.ts',
            ),
            ...(process.env.NODE_ENV === 'development'
                ? {
                      '@lightdash/common/src': path.resolve(
                          __dirname,
                          '../common/src',
                      ),
                      '@lightdash/common': path.resolve(
                          __dirname,
                          '../common/src/index.ts',
                      ),
                      // Dev 默认走 echarts/lib（含 __DEV__ assert），数据异步更新时会触发
                      // cartesianAxisHelper 断言导致图表崩溃；线上 prod bundle 无此问题。
                      echarts: path.resolve(
                          __dirname,
                          'node_modules/echarts/dist/echarts.min.js',
                      ),
                  }
                : {}),
        },
    },
    build: {
        outDir: 'build',
        emptyOutDir: true,
        // 降低到 ES2017 以避免正则表达式命名捕获组等 ES2018 特性在旧浏览器中报错
        // legacy 插件继续为更老的环境注入 polyfill
        target: 'es2017',
        minify: true,
        // Sourcemaps roughly double peak RSS during Rollup; only emit when Sentry
        // upload is configured (Docker/CI already passes SENTRY_AUTH_TOKEN then).
        sourcemap: Boolean(process.env.SENTRY_AUTH_TOKEN),

        rollupOptions: {
            output: {
                manualChunks: {
                    react: [
                        'react',
                        'react-dom',
                        'react-router',
                        'react-hook-form',
                        'react-use',
                        // TODO: removed because of PNPM
                        // 'react-draggable',
                        '@hello-pangea/dnd',
                        '@tanstack/react-query',
                        '@tanstack/react-table',
                        '@tanstack/react-virtual',
                    ],
                    echarts: ['echarts'],
                    ace: ['ace-builds', 'react-ace/lib'],
                    modules: [
                        // TODO: removed because of PNPM
                        // 'ajv',
                        // 'ajv-formats',
                        // 'liquidjs',
                        // 'pegjs',
                        'jspdf',
                        'lodash',
                        'colorjs.io',
                        'zod',
                    ],
                    thirdparty: [
                        '@sentry/react',
                        'rudder-sdk-js',
                        'posthog-js',
                    ],
                    uiw: [
                        '@uiw/react-markdown-preview',
                        '@uiw/react-md-editor',
                    ],
                    mantine: [
                        '@mantine/core',
                        '@mantine/dates',
                        '@mantine/form',
                        '@mantine/hooks',
                        '@mantine/notifications',
                        '@mantine/prism',
                    ],
                },
            },
        },
    },
    test: {
        globals: true,
        environment: 'jsdom',
        setupFiles: './src/testing/vitest.setup.ts',
    },
    server: {
        port: FE_PORT,
        host: true,
        hmr: {
            overlay: true,
        },
        allowedHosts: [
            'lightdash-dev', // for local development with docker
            '.lightdash.dev', // for cloudflared tunnels
        ],
        watch: {
            ignored: [
                // 忽略所有 node_modules，但保留 @lightdash/common 的监听
                '**/node_modules/**',
                '!**/node_modules/@lightdash/common/**',
                // 忽略构建输出目录
                '**/build/**',
                '**/sdk/dist/**',
                // 忽略 TypeScript 构建信息文件
                '**/*.tsbuildinfo',
                // 忽略测试文件（开发时不需要监听）
                '**/*.test.ts',
                '**/*.test.tsx',
                '**/*.spec.ts',
                '**/*.spec.tsx',
                // 忽略 Mock 文件
                '**/__mocks__/**',
                // 忽略 Storybook stories（根据 package.json 配置）
                '**/src/stories/**',
                // 忽略测试覆盖率报告
                '**/coverage/**',
                // 忽略 Storybook 构建输出
                '**/.storybook-static/**',
            ],
            // windows 下使用 polling 解决 HMR 热更新失败问题
            usePolling: true, // fix HMR hot update failure
            interval: 1000, // polling interval (优化为 1s，平衡性能和响应速度)
        },
        proxy: {
            '/api': {
                target: PROXY_TARGET,
                changeOrigin: true,
                // Rewrite cookie domain to localhost so cookies work correctly when proxying to remote server
                cookieDomainRewrite: PROXY_TARGET.includes('localhost')
                    ? undefined
                    : 'localhost',
                // Preserve cookie path when proxying
                cookiePathRewrite: PROXY_TARGET.includes('localhost')
                    ? undefined
                    : '/',
                // Allow insecure certificates when proxying to HTTPS in development
                secure: false,
                // 远程目标：走 keep-alive 连接池（见上方 remoteProxyAgent）
                agent: remoteProxyAgent,
                // Preserve headers including cookies
                configure: (proxy, _options) => {
                    proxy.on('proxyReq', armProxyRequest);
                    proxy.on('proxyRes', (proxyRes, _req, _res) => {
                        const modified = rewriteSetCookieForLocalhost(
                            proxyRes.headers['set-cookie'],
                            PROXY_TARGET,
                        );
                        if (modified) {
                            proxyRes.headers['set-cookie'] = modified;
                        }
                    });
                },
            },
            '/.well-known': {
                // MCP inspector requires .well-known to be on the root, but according to RFC 9728 (OAuth 2.0 Protected Resource Metadata) the .well-known endpoint is not required to be at the root level.
                target: `${PROXY_TARGET}/api/v1/oauth`,
                changeOrigin: true,
                cookieDomainRewrite: PROXY_TARGET.includes('localhost')
                    ? undefined
                    : 'localhost',
                cookiePathRewrite: PROXY_TARGET.includes('localhost')
                    ? undefined
                    : '/',
                secure: false,
                // 远程目标：走 keep-alive 连接池（见上方 remoteProxyAgent）
                agent: remoteProxyAgent,
                configure: (proxy, _options) => {
                    proxy.on('proxyReq', armProxyRequest);
                    proxy.on('proxyRes', (proxyRes, _req, _res) => {
                        const modified = rewriteSetCookieForLocalhost(
                            proxyRes.headers['set-cookie'],
                            PROXY_TARGET,
                        );
                        if (modified) {
                            proxyRes.headers['set-cookie'] = modified;
                        }
                    });
                },
            },
            '/slack/events': {
                target: PROXY_TARGET,
                changeOrigin: true,
                cookieDomainRewrite: PROXY_TARGET.includes('localhost')
                    ? undefined
                    : 'localhost',
                cookiePathRewrite: PROXY_TARGET.includes('localhost')
                    ? undefined
                    : '/',
                secure: false,
                // 远程目标：走 keep-alive 连接池（见上方 remoteProxyAgent）
                agent: remoteProxyAgent,
                configure: (proxy, _options) => {
                    proxy.on('proxyReq', armProxyRequest);
                    proxy.on('proxyRes', (proxyRes, _req, _res) => {
                        const modified = rewriteSetCookieForLocalhost(
                            proxyRes.headers['set-cookie'],
                            PROXY_TARGET,
                        );
                        if (modified) {
                            proxyRes.headers['set-cookie'] = modified;
                        }
                    });
                },
            },
        },
    },
    clearScreen: false,
});

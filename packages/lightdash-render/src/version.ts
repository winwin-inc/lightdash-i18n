/**
 * 渲染器版本信息：进响应的 `renderer` 字段，也由 scripts/build.mjs 写进 dist/version.json 与 banner。
 *
 * 版本号直接从各包的 package.json 读取：开发态（tsx）走 tsconfig paths 解析，
 * 打包时 esbuild 把 JSON 内联进单文件 bundle。
 */
import commonPackage from '@lightdash/common/package.json';
import echartsPackage from 'echarts/package.json';
import ownPackage from '../package.json';
import type { RendererInfo } from './contract';

export const RENDERER_INFO: RendererInfo = {
    name: ownPackage.name,
    version: ownPackage.version,
    echarts: echartsPackage.version,
    common: commonPackage.version,
};

export default RENDERER_INFO;

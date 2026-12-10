/**
 * `dist/vega-stack.js` 的构建入口（IIFE，`platform: browser`）。
 *
 * 把 workspace 已安装的 vega@6.x / vega-lite@6.x / vega-embed@7.x（含 vega-tooltip）打进同一个
 * 浏览器包，并暴露 `globalThis.vegaEmbed`（设计文档 v2 §2）。同时挂出 vega / vegaLite 命名空间，
 * 供 `LightdashRender.version` 诊断读取版本号（与前端同代引擎）。
 *
 * 只被 scripts/build.mjs 使用；不进 tsconfig / 不被 src/ 引用。
 */
import * as vega from 'vega';
import * as vegaLite from 'vega-lite';
import vegaEmbed from 'vega-embed';

globalThis.vegaEmbed = vegaEmbed;
globalThis.vega = vega;
globalThis.vegaLite = vegaLite;

// ESM 命名空间不可改写（vega 6 的 `version` 导出在浏览器包内取不到值），版本号由 scripts/build.mjs 的
// define 注入到静态标记，供 LightdashRender.version 诊断读取（与 dist/version.json 同源）。
globalThis.__VEGA_STACK_VERSIONS__ = {
    vega: __VEGA_VERSION__,
    vegaLite: __VEGA_LITE_VERSION__,
    vegaEmbed: __VEGA_EMBED_VERSION__,
};

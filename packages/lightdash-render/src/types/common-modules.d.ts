/**
 * `@lightdash/common` 的 ESM 产物里 dist/esm 下的各 `.js` 文件没有同目录的 `.d.ts`（类型统一在
 * `dist/types`），深路径导入时 TypeScript 找不到声明。这些叶子模块导出的符号都是
 * `@lightdash/common` 入口的子集，所以这里把深路径声明为入口类型的再导出。
 * 运行时仍然是深路径导入（见 src/common.ts 头注释）。
 */
declare module '@lightdash/common/dist/esm/utils/formatting.js' {
    export * from '@lightdash/common';
}
declare module '@lightdash/common/dist/esm/utils/item.js' {
    export * from '@lightdash/common';
}
declare module '@lightdash/common/dist/esm/types/field.js' {
    export * from '@lightdash/common';
}
declare module '@lightdash/common/dist/esm/types/savedCharts.js' {
    export * from '@lightdash/common';
}
declare module '@lightdash/common/dist/esm/types/timeFrames.js' {
    export * from '@lightdash/common';
}
declare module '@lightdash/common/dist/esm/visualizations/types/index.js' {
    export * from '@lightdash/common';
}
declare module '@lightdash/common/dist/esm/utils/colors.js' {
    export * from '@lightdash/common';
}
declare module '@lightdash/common/dist/esm/types/metricQuery.js' {
    export * from '@lightdash/common';
}
declare module '@lightdash/common/dist/esm/pivot/pivotQueryResults.js' {
    export * from '@lightdash/common';
}

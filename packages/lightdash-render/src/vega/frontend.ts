/**
 * 前端 CustomVisualization 纯函数的入口：只 import 具体文件，不经 `responsive/index.ts` 桶文件
 * （它再导出 `useViewportWidth` → React，离线渲染层拉不进来）。
 *
 * 两种运行形态的互操作：
 *   - esbuild 打包成 ESM 单文件（dist/lightdash-render.mjs）：命名导出在模块命名空间上；
 *   - tsx 直跑源码（npm test / npm run cli）：packages/frontend 的 package.json 没有 `"type": "module"`，
 *     这些 .ts 被 Node 按 CommonJS 加载，ESM 侧只能从 `default` 上拿到命名导出。
 * 这里统一按「命名空间 → default」两种形态取函数，两种运行方式行为一致。
 */
// eslint-disable-next-line import/no-relative-packages -- 有意跨包复用前端纯函数（零漂移）；frontend 不是依赖包，不能走 @lightdash/frontend 深路径
import * as sizingModule from '../../../frontend/src/components/CustomVisualization/normalizeVegaSpecSizing';
// eslint-disable-next-line import/no-relative-packages -- 有意跨包复用前端纯函数（零漂移）；frontend 不是依赖包，不能走 @lightdash/frontend 深路径
import * as labelsModule from '../../../frontend/src/components/CustomVisualization/rewriteVegaSpecFieldLabels';
// eslint-disable-next-line import/no-relative-packages -- 有意跨包复用前端纯函数（零漂移）；frontend 不是依赖包，不能走 @lightdash/frontend 深路径
import * as decomposeModule from '../../../frontend/src/components/CustomVisualization/responsive/decomposeCustomVisSpec';

type SizingModule = typeof sizingModule;
type LabelsModule = typeof labelsModule;
type DecomposeModule = typeof decomposeModule;

type ModuleLike = Record<string, unknown> & { default?: Record<string, unknown> };

const pick = <Name extends string>(mod: unknown, name: Name, source: string): unknown => {
    const like = mod as ModuleLike;
    const direct = like[name];
    if (direct !== undefined) return direct;
    const viaDefault = like.default?.[name];
    if (viaDefault !== undefined) return viaDefault;
    throw new Error(`前端模块 ${source} 没有导出 ${name}`);
};

/** fe/components/CustomVisualization/normalizeVegaSpecSizing.ts：尺寸归一化 */
export const normalizeVegaSpecSizing = pick(
    sizingModule,
    'normalizeVegaSpecSizing',
    'normalizeVegaSpecSizing',
) as SizingModule['normalizeVegaSpecSizing'];

/** 同上：autosize（复合 → pad + contains padding，否则 fit） */
export const getVegaAutosizeConfig = pick(
    sizingModule,
    'getVegaAutosizeConfig',
    'normalizeVegaSpecSizing',
) as SizingModule['getVegaAutosizeConfig'];

/** 同上：根 spec 是否为复合视图（hconcat / vconcat / concat / facet / repeat） */
export const isCompositeVegaSpec = pick(
    sizingModule,
    'isCompositeVegaSpec',
    'normalizeVegaSpecSizing',
) as SizingModule['isCompositeVegaSpec'];

/** fe/components/CustomVisualization/rewriteVegaSpecFieldLabels.ts：rewrite 时 label → fieldId，并删 lightdash / rewrite */
export const prepareSpecForVega = pick(
    labelsModule,
    'prepareSpecForVega',
    'rewriteVegaSpecFieldLabels',
) as LabelsModule['prepareSpecForVega'];

/** fe/components/CustomVisualization/responsive/decomposeCustomVisSpec.ts：desktop / mobile 拆分 + rewrite 标志 */
export const decomposeCustomVisSpec = pick(
    decomposeModule,
    'decomposeCustomVisSpec',
    'decomposeCustomVisSpec',
) as DecomposeModule['decomposeCustomVisSpec'];

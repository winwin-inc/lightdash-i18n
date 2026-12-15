/**
 * 前端查看者侧筛选控件的类型声明。
 *
 * 有意不把 `packages/frontend/src/components/common/Filters/**` 的源码拉进本包的类型检查
 *（它们按前端自己的 tsconfig 编译，放进本包的 strict 配置会报一堆无关错误，而且共享
 * node_modules 的 worktree 里它们的裸导入解析不到）。运行时由 `scripts/filter-bar.mjs`
 * 的解析插件把这两个说明符映射到前端文件。
 */
declare module '@lightdash/frontend-filter-inputs' {
    export interface FilterInputsProps {
        /** FilterType 的值：string | number | date | boolean */
        filterType: string;
        field?: unknown;
        rule: unknown;
        onChange: (rule: { values?: unknown[] }) => void;
        disabled?: boolean;
        clearable?: boolean;
    }
    const FilterInputComponent: (props: FilterInputsProps) => import('react').ReactElement;
    export default FilterInputComponent;
}

declare module '@lightdash/frontend-filters-context' {
    // 值的形状由前端 FiltersContext 定义；这里只要求是个 Context
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const Context: import('react').Context<any>;
    export default Context;
}

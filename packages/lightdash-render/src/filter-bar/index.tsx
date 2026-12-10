/**
 * `LightdashFilterBar`：复用前端查看者侧筛选控件（`common/Filters/FilterInputs`）的独立挂载入口。
 *
 * 设计见 lightdash-hub `docs/render-engine/v2-交互与开发模式设计.md` §3.5.1。产物是单文件 IIFE
 *（React + Mantine 6 + FilterInputs + 本适配层，CSS 在 mount 时注入），由 `scripts/filter-bar.mjs` 构建。
 *
 * - 前端源码一行不改：控件依赖的 4 个 app 级 hook（useHealth / useFieldValues / useProject /
 *   useServerFeatureFlag）在构建时被 `./stubs/` 替换，数据一律来自 `MountOptions`。
 * - 取值闭环：hub 的 `FilterBarItem.value` → 控件的 `rule.values` → 用户改值先进暂存状态 →
 *   点「应用」才 `onApply`，产出与 hub `POST /d/<slug>/filters` 的 `body.filters` 同形。
 * - 单个控件渲染失败只影响那一行（降级成原生输入），不拖垮整条筛选栏。
 */
import { Button, MantineProvider } from '@mantine/core';
import { DatesProvider } from '@mantine/dates';
import dayjs from 'dayjs';
import 'dayjs/locale/zh-cn';
import {
    Component,
    useCallback,
    useEffect,
    useMemo,
    useState,
    type ErrorInfo,
    type ReactNode,
} from 'react';
import { createRoot } from 'react-dom/client';

import FiltersContext from '@lightdash/frontend-filters-context';
import FilterInputComponent from '@lightdash/frontend-filter-inputs';

import { FilterOperator, FilterType } from './common';
import { initI18n } from './i18n';
import { MountOptionsContext, useMountOptions } from './mount-context';
import { isThenable } from './types';
import type {
    FilterBarItem,
    FilterField,
    FilterValues,
    MountOptions,
    MountResult,
} from './types';
import { hubValues, initialStaged, sameValues, stagedFromValues } from './values';

/** 构建时注入（见 scripts/filter-bar.mjs）；用 tsx 直接跑时这些全局不存在 */
declare const __FILTER_BAR_CSS__: string | undefined;
declare const __FILTER_BAR_VERSION__: string | undefined;

export const version: string =
    typeof __FILTER_BAR_VERSION__ === 'undefined' ? 'dev' : __FILTER_BAR_VERSION__;

const CSS_ELEMENT_ID = 'lightdash-filter-bar-css';
/** 适配层自己的样式；前端 CSS module 的内容由构建追加在后面 */
const BASE_CSS = `
.ldr-fb-bar{display:flex;flex-wrap:wrap;align-items:center;gap:8px 12px;padding:4px 0;color:#343a40;font:13px/1.5 -apple-system,"PingFang SC","Microsoft YaHei",sans-serif}
.ldr-fb-row{display:flex;align-items:center;gap:8px;min-width:0}
.ldr-fb-label{color:#495057;white-space:nowrap}
.ldr-fb-control{min-width:220px}
.ldr-fb-unsupported,.ldr-fb-hint{color:#868e96;font-size:12px}
.ldr-fb-native,.ldr-fb-range input{height:36px;padding:0 10px;border:1px solid #ced4da;border-radius:4px;background:#fff;font:inherit;color:inherit}
.ldr-fb-range{display:inline-flex;align-items:center;gap:6px}
.ldr-fb-actions{display:flex;align-items:center;gap:8px;margin-left:auto}
`;
const EMBEDDED_CSS: string = typeof __FILTER_BAR_CSS__ === 'undefined' ? '' : __FILTER_BAR_CSS__;

const injectCss = (): void => {
    if (typeof document === 'undefined' || document.getElementById(CSS_ELEMENT_ID)) return;
    const style = document.createElement('style');
    style.id = CSS_ELEMENT_ID;
    style.textContent = `${BASE_CSS}\n${EMBEDDED_CSS}`;
    document.head.appendChild(style);
};

/** hub 给的是枚举值本身（'equals' / 'date' …）：只校验「是否为合法枚举值」，不能拿值当下标去查枚举 */
const enumValue = (
    candidates: readonly string[],
    value: string | undefined,
    fallback: string,
): string => (value && candidates.includes(value) ? value : fallback);

const FILTER_TYPES = Object.values(FilterType) as string[];
const OPERATORS = Object.values(FilterOperator) as string[];

/** 控件分派用的规则对象（`isFilterRule` 只看 id / target / operator 三个键在不在） */
interface RuleForControl {
    id: string;
    operator: string;
    values: unknown[];
    target: { fieldId: string; tableName: string };
    settings?: Record<string, unknown>;
    disabled: boolean;
    singleValue: boolean;
    label?: string;
    required?: boolean;
}

const buildRule = (item: FilterBarItem, values: readonly unknown[]): RuleForControl => ({
    id: item.id,
    operator: enumValue(OPERATORS, item.operator, FilterOperator.EQUALS),
    values: [...values],
    target: { fieldId: item.fieldId, tableName: item.tableName },
    settings: item.settings ?? undefined,
    disabled: Boolean(item.disabledByAuthor),
    singleValue: item.singleValue ?? item.valueShape === 'single',
    label: item.label,
    required: item.required,
});

/** hub 没给 `getField`、`item.field` 也没有时：用 fieldId / tableName / label 拼一个最小字段对象 */
const fallbackField = (item: FilterBarItem): FilterField => {
    const given = item.field;
    if (given && typeof given === 'object' && typeof given.name === 'string') return given;
    const prefix = item.tableName ? `${item.tableName}_` : '';
    const name = item.fieldId.startsWith(prefix) ? item.fieldId.slice(prefix.length) : item.fieldId;
    return {
        name,
        label: item.label,
        table: item.tableName,
        fieldType: 'dimension',
        type: item.filterType,
        timeInterval: item.timeInterval ?? null,
    };
};

/**
 * 交给控件的字段对象带上规则自己的 `fieldId`：stub 的 `useFieldValues` 靠它查候选值。
 * 不能用 `table_name` 反推——hub 给的 `field.name` 取自 explore 条目，不保证等于 fieldId 去前缀。
 */
const withFieldId = (field: FilterField, fieldId: string): FilterField =>
    field.fieldId === fieldId ? field : { ...field, fieldId };

const text = (value: unknown): string => (value === null || value === undefined ? '' : String(value));

const splitMulti = (raw: string): (string | number)[] =>
    raw
        .split(/[,，]/)
        .map((part) => part.trim())
        .filter(Boolean)
        .map((part) => (/^-?\d+(\.\d+)?$/.test(part) ? Number(part) : part));

/** 控件渲染失败时这一行的降级输入：只求能用，不求好看 */
const NativeFallback = ({
    item,
    values,
    onChange,
}: {
    item: FilterBarItem;
    values: readonly unknown[];
    onChange: (values: unknown[]) => void;
}): ReactNode => {
    const shape = item.valueShape ?? 'single';
    const type =
        item.filterType === 'number'
            ? 'number'
            : item.filterType === 'date'
              ? item.timeInterval === 'MONTH'
                  ? 'month'
                  : 'date'
              : 'text';
    if (shape === 'none') return null;
    if (shape === 'range') {
        const low = text(values[0]);
        const high = text(values[1]);
        return (
            <span className="ldr-fb-range">
                <input type={type} value={low} onChange={(event) => onChange([event.target.value, high])} />
                <span>–</span>
                <input type={type} value={high} onChange={(event) => onChange([low, event.target.value])} />
            </span>
        );
    }
    if (shape === 'multi') {
        return (
            <input
                type="text"
                className="ldr-fb-native"
                value={values.map(text).join(', ')}
                placeholder="多个值用逗号分隔"
                onChange={(event) => onChange(splitMulti(event.target.value))}
            />
        );
    }
    return (
        <input
            type={type}
            className="ldr-fb-native"
            value={text(values[0])}
            onChange={(event) => onChange(event.target.value === '' ? [] : [event.target.value])}
        />
    );
};

interface BoundaryProps {
    children: ReactNode;
    renderFallback: () => ReactNode;
}
interface BoundaryState {
    failed: boolean;
}

/** 单行错误边界：一个控件抛错只降级这一行 */
class RowBoundary extends Component<BoundaryProps, BoundaryState> {
    state: BoundaryState = { failed: false };

    static getDerivedStateFromError(): BoundaryState {
        return { failed: true };
    }

    componentDidCatch(error: Error, info: ErrorInfo): void {
        console.error('[LightdashFilterBar] 筛选控件渲染失败，该行已降级为原生输入', error, info.componentStack);
    }

    render(): ReactNode {
        return this.state.failed ? this.props.renderFallback() : this.props.children;
    }
}

const FilterRow = ({
    item,
    values,
    onChange,
}: {
    item: FilterBarItem;
    values: readonly unknown[];
    onChange: (values: unknown[]) => void;
}): ReactNode => {
    const { getField } = useMountOptions();
    const field = useMemo(
        () => withFieldId(getField(item.fieldId, item.tableName) ?? fallbackField(item), item.fieldId),
        [getField, item],
    );
    const rule = useMemo(() => buildRule(item, values), [item, values]);
    const filterType = enumValue(FILTER_TYPES, item.filterType, '');
    const disabled = Boolean(item.disabledByAuthor || item.readOnly);
    return (
        <div className="ldr-fb-row" data-fb-field-id={item.fieldId}>
            <span className="ldr-fb-label" title={item.label}>
                {item.label}
            </span>
            <div className="ldr-fb-control">
                {filterType ? (
                    <RowBoundary renderFallback={() => <NativeFallback item={item} values={values} onChange={onChange} />}>
                        <FilterInputComponent
                            filterType={filterType}
                            field={field}
                            rule={rule}
                            disabled={disabled}
                            clearable={item.clearable !== false}
                            onChange={(next) => onChange(next.values ?? [])}
                        />
                    </RowBoundary>
                ) : (
                    <span className="ldr-fb-unsupported">不支持的筛选类型：{text(item.filterType)}</span>
                )}
            </div>
        </div>
    );
};

type Staged = Record<string, unknown[]>;

interface Controls {
    replace?: (values: FilterValues) => void;
}

const FilterBarApp = ({ options, controls }: { options: MountOptions; controls: Controls }) => {
    const { items } = options;
    const [staged, setStaged] = useState<Staged>(() => initialStaged(items));
    const [applied, setApplied] = useState<Staged>(() => initialStaged(items));
    // 已受理但 hub 还没给回音（POST 在途）：按钮置灰，避免重复提交
    const [applying, setApplying] = useState(false);
    const dirty = !sameValues(items, staged, applied);

    const replace = useCallback((values: FilterValues) => {
        const next = stagedFromValues(items, values);
        setStaged(next);
        setApplied(next);
    }, [items]);
    useEffect(() => {
        controls.replace = replace;
    }, [controls, replace]);

    const itemsMap = useMemo(() => {
        const map: Record<string, unknown> = {};
        items.forEach((item) => {
            if (!(item.fieldId in map)) {
                map[item.fieldId] = withFieldId(
                    options.getField(item.fieldId, item.tableName) ?? fallbackField(item),
                    item.fieldId,
                );
            }
        });
        return map;
    }, [items, options]);

    // 前端控件通过这个 context 取字段；projectUuid 只被原 useFieldValues 用来拼请求 key
    //（已替换成 stub），但 FilterStringAutoComplete 缺它会直接 throw
    const filtersContext = useMemo(
        () => ({
            projectUuid: 'lightdash-render',
            dashboardSlug: undefined,
            dashboardName: undefined,
            dashboardUuid: undefined,
            itemsMap,
            baseTable: undefined,
            startOfWeek: undefined,
            metricQueryTimezone: undefined,
            getField: (rule: { target?: { fieldId?: string } }) => {
                const fieldId = rule?.target?.fieldId;
                return fieldId ? itemsMap[fieldId] : undefined;
            },
            // 级联候选由 hub 服务端按已应用的筛选带条件（设计 §3.5）；暂存值不参与
            getAutocompleteFilterGroup: () => undefined,
            popoverProps: undefined,
        }),
        [itemsMap],
    );

    const visible = items.filter((item) => !item.hidden);
    if (visible.length === 0) return null;

    return (
        <MountOptionsContext.Provider value={options}>
            <MantineProvider>
                <DatesProvider settings={{ locale: 'zh-cn', firstDayOfWeek: 1 }}>
                    <FiltersContext.Provider value={filtersContext}>
                        <div className="ldr-fb-bar" data-fb-state={dirty ? 'dirty' : 'clean'}>
                            {visible.map((item) => (
                                <FilterRow
                                    key={item.id}
                                    item={item}
                                    values={staged[item.id] ?? []}
                                    onChange={(values) =>
                                        setStaged((old) => ({ ...old, [item.id]: values }))
                                    }
                                />
                            ))}
                            <span className="ldr-fb-spacer" />
                            <span className="ldr-fb-actions">
                                {dirty && <span className="ldr-fb-hint">有未应用的筛选</span>}
                                {dirty && (
                                    <Button
                                        variant="subtle"
                                        size="xs"
                                        onClick={() => setStaged(applied)}
                                    >
                                        重置
                                    </Button>
                                )}
                                <Button
                                    size="xs"
                                    data-fb-apply=""
                                    disabled={!dirty || applying}
                                    onClick={() => {
                                        const submitted = staged;
                                        // 没受理（false / 抛错 / reject）：页面还停在上一次生效的筛选上，
                                        // 控件值跟着退回去，改一改还能再点「应用」
                                        const reject = (): void => {
                                            setApplying(false);
                                            setStaged(applied);
                                            setApplied(applied);
                                        };
                                        setApplied(submitted);
                                        let result: unknown;
                                        try {
                                            result = options.onApply(hubValues(items, submitted));
                                        } catch (error) {
                                            reject();
                                            throw error;
                                        }
                                        if (isThenable(result)) {
                                            setApplying(true);
                                            Promise.resolve(result).then(
                                                (accepted) =>
                                                    accepted === false ? reject() : setApplying(false),
                                                () => reject(),
                                            );
                                        } else if (result === false) {
                                            reject();
                                        }
                                    }}
                                >
                                    {applying ? '应用中…' : '应用'}
                                </Button>
                            </span>
                        </div>
                    </FiltersContext.Provider>
                </DatesProvider>
            </MantineProvider>
        </MountOptionsContext.Provider>
    );
};

/**
 * 挂载筛选栏。挂载是异步的（React 18+）：紧跟着调 `setValues` 可能赶在首次渲染之前，
 * 外部状态请在页面层面通过 `items[].value` 给。
 */
export const mount = (el: HTMLElement, options: MountOptions): MountResult => {
    if (!el) throw new Error('LightdashFilterBar.mount：挂载点为空');
    if (!Array.isArray(options.items)) {
        throw new Error('LightdashFilterBar.mount：options.items 必须是数组');
    }
    dayjs.locale('zh-cn');
    initI18n(options.locale ?? 'zh');
    injectCss();
    el.setAttribute('data-lightdash-filter-bar', version);
    const controls: Controls = {};
    const root = createRoot(el);
    root.render(<FilterBarApp options={options} controls={controls} />);
    return {
        setValues: (values) => controls.replace?.(values),
        destroy: () => {
            root.unmount();
            el.removeAttribute('data-lightdash-filter-bar');
        },
    };
};

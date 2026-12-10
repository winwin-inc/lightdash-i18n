import { MantineProvider } from '@mantine/core';
import { useContext, useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';

import FiltersContext from '../../../../frontend/src/components/common/Filters/context';
import FilterInputComponent from '../../../../frontend/src/components/common/Filters/FilterInputs';
import { FilterOperator, FilterType } from './generated/common-shim';
import { initI18n } from './i18n';
import { SpikeOptionsContext } from './spike-context';
import type { FilterBarItem, MountOptions, MountResult } from './types';

/**
 * spike 入口：把 hub 侧的 FilterBarItem[] 适配成前端查看者侧的受控 FilterInputs。
 *
 * 前端源码一行不改：分派规则直接复用 FilterInputs/index.tsx
 * （filterType → DefaultFilterInputs / DateFilterInputs / BooleanFilterInputs）。
 */

type ValuesMap = Record<string, unknown[]>;

// hub 传来的就是枚举值本身（'equals' / 'date' …）：只能按「是否为合法枚举值」校验，
// 不能拿值当下标去查枚举（FilterType['date'] 是 undefined，会把日期也兜底成字符串）
const enumValue = <T extends Record<string, string>>(e: T, value: string, fallback: string) =>
    (Object.values(e) as string[]).includes(value) ? value : fallback;

const buildRule = (item: FilterBarItem, values: unknown[] | undefined) => ({
    id: item.id,
    operator: enumValue(FilterOperator, item.operator, FilterOperator.EQUALS),
    values: values ?? [],
    target: { fieldId: item.fieldId, tableName: item.tableName },
    settings: item.settings,
    disabled: item.disabledByAuthor,
    singleValue: item.singleValue ?? item.valueShape === 'single',
    label: item.label,
});

const FilterRow = ({
    item,
    values,
    onChange,
}: {
    item: FilterBarItem;
    values: unknown[] | undefined;
    onChange: (values: unknown[]) => void;
}) => {
    const options = useContext(SpikeOptionsContext) as MountOptions;
    const field = options.getField(item.fieldId, item.tableName);
    const rule = buildRule(item, values);
    const filterType = enumValue(FilterType, item.filterType, FilterType.STRING) as FilterType;

    return (
        <div className="ldb-filter-row">
            <label className="ldb-filter-label">{item.label}</label>
            <div className="ldb-filter-control">
                <FilterInputComponent
                    filterType={filterType}
                    field={field}
                    rule={rule}
                    onChange={(newRule) => {
                        onChange((newRule.values ?? []) as unknown[]);
                    }}
                    clearable={item.clearable !== false}
                    disabled={item.disabledByAuthor}
                />
            </div>
        </div>
    );
};

const App = ({
    items,
    values,
    onValuesChange,
}: {
    items: FilterBarItem[];
    values: ValuesMap;
    onValuesChange: (next: ValuesMap) => void;
}) => {
    const options = useContext(SpikeOptionsContext) as MountOptions;

    const itemsMap = useMemo(() => {
        const map: Record<string, unknown> = {};
        items.forEach((item) => {
            map[item.fieldId] = options.getField(item.fieldId, item.tableName);
        });
        return map;
    }, [items, options]);

    const contextValue = useMemo(
        () => ({
            // FilterStringAutoComplete 在 projectUuid 缺失时直接 throw
            projectUuid: 'spike-project',
            dashboardSlug: undefined,
            dashboardName: undefined,
            dashboardUuid: undefined,
            itemsMap: itemsMap as never,
            baseTable: undefined,
            startOfWeek: undefined,
            metricQueryTimezone: undefined,
            getField: (rule: { target?: { fieldId?: string } }) => {
                const fieldId = rule?.target?.fieldId;
                if (!fieldId) return undefined;
                return itemsMap[fieldId] as never;
            },
            getAutocompleteFilterGroup: () => undefined,
            popoverProps: undefined,
        }),
        [itemsMap],
    );

    return (
        <FiltersContext.Provider value={contextValue}>
            <div className="ldb-filter-bar">
                {items
                    .filter((item) => !item.hidden)
                    .map((item) => (
                        <FilterRow
                            key={item.id}
                            item={item}
                            values={values[item.id]}
                            onChange={(next) => {
                                onValuesChange({ ...values, [item.id]: next });
                            }}
                        />
                    ))}
            </div>
        </FiltersContext.Provider>
    );
};

export const mount = (el: HTMLElement, options: MountOptions): MountResult => {
    initI18n(options.locale ?? 'zh');

    const root = createRoot(el);
    let replaceValues: ((values: ValuesMap) => void) | null = null;

    const Root = () => {
        // 受控组件要闭环：控件改值 → 这里存状态 → 回传给控件。只调 onApply 不回写的话，
        // 一重绘（失焦、别的控件变化）已选值就丢了（spike 第一版踩过）。
        const [values, setValues] = useState<ValuesMap>({});
        useEffect(() => {
            replaceValues = setValues;
            return () => {
                replaceValues = null;
            };
        }, []);

        return (
            <SpikeOptionsContext.Provider value={options}>
                <MantineProvider>
                    <App
                        items={options.items}
                        values={values}
                        onValuesChange={(next) => {
                            setValues(next);
                            options.onApply(next);
                        }}
                    />
                </MantineProvider>
            </SpikeOptionsContext.Provider>
        );
    };

    root.render(<Root />);

    return {
        setValues: (values: Record<string, unknown>) => {
            replaceValues?.(values as ValuesMap);
        },
        destroy: () => {
            root.unmount();
        },
    };
};

export default mount;

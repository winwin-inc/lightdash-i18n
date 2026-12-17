import {
    DimensionType,
    FieldType,
    FilterOperator,
    FilterType,
    TimeFrames,
    UnitOfTime,
    WeekDay,
    type DashboardFilterRule,
    type Dimension,
} from '@lightdash/common';
import { act, screen, waitFor } from '@testing-library/react';
import { useState, type FC } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { renderWithProviders } from '../../../../testing/testUtils';
import FiltersProvider from '../FiltersProvider';
import DateFilterInputs from './DateFilterInputs';

// 轻量替身：只暴露 minDate / maxDate / value 与一个改起始月的按钮。
// 不 mock FilterDynamicDateRangePicker / DateFilterInputs 本身，
// 这样「查看者改值」走真实的 writeFixed 路径。
vi.mock('./FilterMonthAndYearPicker', async () => {
    const { createElement } = await import('react');
    type StubProps = {
        value?: Date | null;
        minDate?: Date;
        maxDate?: Date;
        onChange: (value: Date | null) => void;
    };
    const StubPicker = (props: StubProps) =>
        createElement(
            'div',
            {
                'data-testid': 'month-picker',
                'data-value': props.value ? props.value.toISOString() : '',
                'data-min-date': props.minDate
                    ? props.minDate.toISOString()
                    : '',
                'data-max-date': props.maxDate
                    ? props.maxDate.toISOString()
                    : '',
            },
            createElement(
                'button',
                {
                    type: 'button',
                    onClick: () => props.onChange(new Date('2025-03-01')),
                },
                'pick-month',
            ),
        );
    return { default: StubPicker };
});

// 月份维度字段（DATE 类型 + MONTH timeInterval + fieldType=DIMENSION）：
// EQUALS 的 MONTH 分支用 isDimension(field) 门控（IN_BETWEEN 分支不需要），
// 所以 fieldType 必须存在
const monthField = {
    name: 'orders_created_month',
    label: 'Created month',
    table: 'orders',
    tableLabel: 'Orders',
    type: DimensionType.DATE,
    fieldType: FieldType.DIMENSION,
    timeInterval: TimeFrames.MONTH,
} as unknown as Dimension;

// 看板规则：月粒度「在之间」+ 动态默认值 + 动态上限 + 24 个月滚动窗口
const createDynamicRule = (): DashboardFilterRule => ({
    id: 'filter-1',
    label: 'Created month',
    operator: FilterOperator.IN_BETWEEN,
    target: {
        fieldId: 'orders_created_month',
        tableName: 'orders',
    },
    values: [],
    dateRangeGranularity: TimeFrames.MONTH,
    enableDynamicMaxAllowedDate: true,
    rollingMinAllowedMonths: 24,
    settings: {
        dateRange: {
            mode: 'dynamic',
            start: { direction: 'ago', count: 12, unit: UnitOfTime.months },
            end: { direction: 'ago', count: 1, unit: UnitOfTime.months },
        },
    },
});

// 看板规则：单值月份「是」+ 动态默认值（上月）+ 动态上限。
// 真实形状：不带 dateRangeGranularity（粒度是字段属性，非区间算子由
// DateFilterInputs 用 field.timeInterval 补 MONTH）
const createDynamicEqualsRule = (): DashboardFilterRule => ({
    id: 'filter-2',
    label: 'Order month',
    operator: FilterOperator.EQUALS,
    target: {
        fieldId: 'orders_created_month',
        tableName: 'orders',
    },
    values: [],
    enableDynamicMaxAllowedDate: true,
    settings: {
        singleDate: {
            mode: 'dynamic',
            preset: 'lastAvailableMonth',
            count: 1,
        },
    },
});

type HarnessProps = {
    rule: DashboardFilterRule;
    onRuleChange: (rule: DashboardFilterRule) => void;
};

const ViewerHarness: FC<HarnessProps> = ({ rule, onRuleChange }) => {
    const [currentRule, setCurrentRule] = useState(rule);
    return (
        <FiltersProvider startOfWeek={WeekDay.MONDAY}>
            <DateFilterInputs
                filterType={FilterType.DATE}
                field={monthField}
                rule={currentRule}
                onChange={(next) => {
                    setCurrentRule(next);
                    onRuleChange(next);
                }}
                isEditMode={false}
            />
        </FiltersProvider>
    );
};

const getPickers = (): HTMLElement[] => screen.getAllByTestId('month-picker');

describe('DateFilterInputs — viewer override keeps frozen date bounds', () => {
    it('end-month picker keeps its max bound after the viewer changes the start month', async () => {
        const latestRules: DashboardFilterRule[] = [];
        renderWithProviders(
            <ViewerHarness
                rule={createDynamicRule()}
                onRuleChange={(rule) => latestRules.push(rule)}
            />,
        );

        const [startPicker, endPicker] = getPickers();
        expect(endPicker).toBeDefined();
        expect(startPicker).toBeDefined();

        // 初始：动态上限生效，结束月 picker 的 maxDate 非 undefined
        const initialEndMax = endPicker.getAttribute('data-max-date');
        expect(initialEndMax).not.toBe('');
        const initialStartMax = startPicker.getAttribute('data-max-date');
        expect(initialStartMax).not.toBe('');

        // 查看者改起始月（触发真实 writeFixed）：第一个替身实例是起始月
        await act(async () => {
            const startButton = (
                await screen.findAllByRole('button', { name: 'pick-month' })
            )[0];
            startButton.click();
        });

        await waitFor(() => {
            expect(latestRules.length).toBeGreaterThan(0);
        });

        const [startPickerAfter, endPickerAfter] = getPickers();

        // 结束月 picker 的 maxDate 与改前完全相等（同一时间戳）——不再丢失
        const endMaxAfter = endPickerAfter.getAttribute('data-max-date');
        expect(endMaxAfter).toBe(initialEndMax);

        // 起始月 picker 的 maxDate 不超过上限（fixedEnd ?? 上限）
        const startMaxAfter = startPickerAfter.getAttribute('data-max-date');
        expect(startMaxAfter).not.toBe('');
        expect(new Date(startMaxAfter!).getTime()).toBeLessThanOrEqual(
            new Date(initialEndMax!).getTime(),
        );

        // 写到会话规则上的冻结字段：settings.dateRange 被剥、约束字段冻结为静态边界
        const overridden = latestRules[latestRules.length - 1];
        expect(
            (overridden.settings as { dateRange?: unknown } | undefined)
                ?.dateRange,
        ).toBeUndefined();
        expect(overridden.minAllowedDate).not.toBeUndefined();
        expect(overridden.maxAllowedDate).not.toBeUndefined();
        expect(overridden.rollingMinAllowedMonths).toBeUndefined();
        expect(overridden.enableDynamicMaxAllowedDate).toBeUndefined();
    });

    it('month EQUALS picker keeps its max bound after the viewer picks a month', async () => {
        const latestRules: DashboardFilterRule[] = [];
        renderWithProviders(
            <ViewerHarness
                rule={createDynamicEqualsRule()}
                onRuleChange={(rule) => latestRules.push(rule)}
            />,
        );

        // FilterDynamicMonthPicker 内部同样用 ./FilterMonthAndYearPicker →
        // 现有替身对它也生效，查看模式只渲染一个实例
        const picker = getPickers()[0];
        expect(picker).toBeDefined();

        // 初始：动态上限生效，picker 的 maxDate 非 undefined
        const initialMax = picker.getAttribute('data-max-date');
        expect(initialMax).not.toBe('');

        // 查看者改选月份（触发真实 writeFixed）
        await act(async () => {
            screen.getByRole('button', { name: 'pick-month' }).click();
        });

        await waitFor(() => {
            expect(latestRules.length).toBeGreaterThan(0);
        });

        // 与日期无关的断言：改前/改后 maxDate 相等且非空（不再丢失上限）
        const pickerAfter = getPickers()[0];
        const maxAfter = pickerAfter.getAttribute('data-max-date');
        expect(maxAfter).not.toBe('');
        expect(maxAfter).toBe(initialMax);

        // 写到会话规则上的冻结字段：settings.singleDate 被剥、动态上限冻结为静态边界
        const overridden = latestRules[latestRules.length - 1];
        expect(
            (overridden.settings as { singleDate?: unknown } | undefined)
                ?.singleDate,
        ).toBeUndefined();
        expect(overridden.maxAllowedDate).not.toBeUndefined();
        expect(overridden.enableDynamicMaxAllowedDate).toBeUndefined();
    });
});

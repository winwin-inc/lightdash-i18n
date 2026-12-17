import {
    assertUnreachable,
    DimensionType,
    FilterOperator,
    FilterType,
    formatBoolean,
    formatDate,
    getFilterTypeFromItem,
    getItemId,
    getLocalTimeDisplay,
    isCustomSqlDimension,
    isDashboardFilterRule,
    isDateRangeDynamic,
    isDimension,
    isField,
    isFilterableItem,
    isFilterRule,
    isMomentInput,
    isSingleDateDynamic,
    resolveDateRangeValues,
    resolveSingleDateValue,
    TimeFrames,
    type AnyType,
    type BaseFilterRule,
    type ConditionalRuleLabel,
    type CustomSqlDimension,
    type DashboardFilterableField,
    type DateRangeSetting,
    type Field,
    type FilterableItem,
    type SingleDateSetting,
    type TableCalculation,
} from '@lightdash/common';
import dayjs from 'dayjs';
import isEmpty from 'lodash/isEmpty';
import uniq from 'lodash/uniq';
import { type MomentInput } from 'moment';
import { useTranslation } from 'react-i18next';
import {
    clampDateRangeValuesToBounds,
    resolveRuleBounds,
    type RuleDateBoundsInput,
} from '../utils/filterDateUtils';
import { useFilterOperatorLabel } from './constants';
import { useUnitOfTimeLabels } from './useUnitOfTimeLabels';

const useTimeFilterOptions = (): Array<{
    value: FilterOperator;
    label: string;
}> => {
    const { getFilterOptions } = useFilterOperatorLabel();
    const { t } = useTranslation();

    return [
        ...getFilterOptions([
            FilterOperator.NULL,
            FilterOperator.NOT_NULL,
            FilterOperator.EQUALS,
            FilterOperator.NOT_EQUALS,
            FilterOperator.IN_THE_PAST,
            FilterOperator.NOT_IN_THE_PAST,
            FilterOperator.IN_THE_NEXT,
            FilterOperator.IN_THE_CURRENT,
            FilterOperator.NOT_IN_THE_CURRENT,
        ]),
        {
            value: FilterOperator.LESS_THAN,
            label: t(
                'components_common_filters_inputs.time_filter_options.is_before',
            ),
        },
        {
            value: FilterOperator.LESS_THAN_OR_EQUAL,
            label: t(
                'components_common_filters_inputs.time_filter_options.is_on_or_before',
            ),
        },
        {
            value: FilterOperator.GREATER_THAN,
            label: t(
                'components_common_filters_inputs.time_filter_options.is_after',
            ),
        },
        {
            value: FilterOperator.GREATER_THAN_OR_EQUAL,
            label: t(
                'components_common_filters_inputs.time_filter_options.is_on_or_after',
            ),
        },
        {
            value: FilterOperator.IN_BETWEEN,
            label: t(
                'components_common_filters_inputs.time_filter_options.is_between',
            ),
        },
        {
            value: FilterOperator.FROM_START_TO_LATEST_MONTH,
            label: t(
                'components_common_filters_inputs.time_filter_options.to_latest_month',
            ),
        },
    ];
};

export const useFilterOperatorOptions = () => {
    const { getFilterOptions } = useFilterOperatorLabel();
    const timeFilterOptions = useTimeFilterOptions();

    return (
        filterType: FilterType,
    ): Array<{ value: FilterOperator; label: string }> => {
        switch (filterType) {
            case FilterType.STRING:
                return getFilterOptions([
                    FilterOperator.NULL,
                    FilterOperator.NOT_NULL,
                    FilterOperator.EQUALS,
                    FilterOperator.NOT_EQUALS,
                    FilterOperator.STARTS_WITH,
                    FilterOperator.ENDS_WITH,
                    FilterOperator.INCLUDE,
                    FilterOperator.NOT_INCLUDE,
                ]);
            case FilterType.NUMBER:
                return getFilterOptions([
                    FilterOperator.NULL,
                    FilterOperator.NOT_NULL,
                    FilterOperator.EQUALS,
                    FilterOperator.NOT_EQUALS,
                    FilterOperator.LESS_THAN,
                    FilterOperator.LESS_THAN_OR_EQUAL,
                    FilterOperator.GREATER_THAN,
                    FilterOperator.GREATER_THAN_OR_EQUAL,
                    FilterOperator.IN_BETWEEN,
                    FilterOperator.NOT_IN_BETWEEN,
                ]);
            case FilterType.BOOLEAN:
                return getFilterOptions([
                    FilterOperator.NULL,
                    FilterOperator.NOT_NULL,
                    FilterOperator.EQUALS,
                    FilterOperator.NOT_EQUALS,
                ]);
            case FilterType.DATE:
                return timeFilterOptions;
            default:
                return assertUnreachable(
                    filterType,
                    `Unexpected filter type: ${filterType}`,
                );
        }
    };
};

// Effective display granularity for a date filter chip.
// The user-chosen `dateRangeGranularity` on the dashboard rule wins;
// otherwise we always default to DAY. Field timeInterval is intentionally
// not used as a fallback — the user opts in to month/quarter/year display
// via the date selector, and exploring a day-typed field with no override
// should always show day-level dates.
const getEffectiveDateInterval = (rule: BaseFilterRule): TimeFrames => {
    if (rule.dateRangeGranularity) return rule.dateRangeGranularity;
    return TimeFrames.DAY;
};

/**
 * Keep a dynamic rule's current values while preventing downstream consumers
 * from resolving its saved dynamic default again.
 */
export const getDateRangeRuleWithFixedValues = <
    T extends BaseFilterRule & {
        settings?: { dateRange?: DateRangeSetting };
    },
>(
    rule: T,
): T => {
    if (!isDateRangeDynamic(rule) || !rule.settings) return rule;

    const { dateRange: _drop, ...settings } = rule.settings;

    return {
        ...rule,
        settings,
    } as T;
};

/**
 * Strip `settings.singleDate` so a viewer override becomes a fixed value
 * for the rest of the session (saved dynamic default is not rewritten).
 */
export const getSingleDateRuleWithFixedValues = <
    T extends BaseFilterRule & {
        settings?: { singleDate?: SingleDateSetting };
    },
>(
    rule: T,
): T => {
    if (!isSingleDateDynamic(rule) || !rule.settings) return rule;

    const { singleDate: _drop, ...settings } = rule.settings;

    return {
        ...rule,
        settings,
    } as T;
};

/**
 * Freeze a dynamic rule's author-configured date bounds into static
 * `minAllowedDate` / `maxAllowedDate` for the current moment. Viewer-mode
 * session rules ONLY.
 *
 * Why freeze instead of just stripping: stripping `settings.dateRange` /
 * `settings.singleDate` (as getDateRangeRuleWithFixedValues /
 * getSingleDateRuleWithFixedValues do) turns the rule into "fixed mode" for
 * `resolveRuleBounds`, which then consumes only static min/max and silently
 * drops the dynamic-only constraints — the rolling lower bound
 * (`rollingMinAllowedMonths`) and the follow-data dynamic upper bound
 * (`enableDynamicMaxAllowedDate`). A viewer who overrides one bound of a
 * dynamic default could then pick months beyond the allowed window (and chip
 * display / query clamping would lose the cap too). Freezing resolves the
 * dynamic bounds at "now" (while settings are still present) and writes them
 * back as static bounds, clearing the dynamic-only fields — the same shape
 * save-time normalization (`stripDisallowedDynamicDateRange`) produces for
 * fixed mode.
 *
 * Granularity resolution: explicit `granularityOverride` > rule-level
 * `dateRangeGranularity` > MONTH fallback for single-date dynamic rules.
 * The fallback is safe because the singleDate dynamic default (last available
 * month, gated by `isSingleDateMonthEquals` in FilterSettings) is only
 * offered on month fields — real single-value EQUALS rules carry NO
 * `dateRangeGranularity` (granularity is a field attribute), so without the
 * fallback `resolveRuleBounds` would resolve at DAY and drop both the rolling
 * min and the dynamic max. The override/fallback is used for resolution
 * only; `dateRangeGranularity` is never written onto the returned rule
 * (EQUALS rules must not carry it — the cross-tab compatibility gate reads
 * granularity).
 *
 * Session semantics: bounds are frozen at override time. The frozen rule is
 * no longer dynamic, so they do not roll forward within the same session
 * (including across the monthly data-availability day); a refresh or revert
 * restores the dynamic default. "Round-trip exactness" of the written bounds
 * through `resolveRuleBounds` only holds for MONTH/QUARTER range rules
 * (dynamic bounds align to period boundaries); DAY/YEAR dynamic configs are
 * legacy/invalid and resolve no bounds.
 *
 * Outbound query copies must keep going through
 * `prepareDashboardFilterRuleForQuery` (which uses the plain strip helpers) —
 * this freeze is a viewer-session UI concern and must not be persisted or
 * leak into storage.
 */
export const freezeDynamicDateBoundsForViewer = <
    T extends BaseFilterRule & {
        settings?: {
            dateRange?: DateRangeSetting;
            singleDate?: SingleDateSetting;
        };
        minAllowedDate?: string;
        maxAllowedDate?: string;
        dateRangeGranularity?: TimeFrames;
        enableDynamicMaxAllowedDate?: boolean;
        rollingMinAllowedMonths?: number;
    },
>(
    rule: T,
    now: Date = new Date(),
    granularityOverride?: TimeFrames,
): T => {
    if (!isDateRangeDynamic(rule) && !isSingleDateDynamic(rule)) return rule;

    // Resolve while settings are still present so the dynamic branch of
    // resolveRuleBounds applies (rolling min + follow-data dynamic max).
    const granularity =
        granularityOverride ??
        rule.dateRangeGranularity ??
        (isSingleDateDynamic(rule) ? TimeFrames.MONTH : undefined);
    const { minDate, maxDate } = resolveRuleBounds(
        { ...rule, dateRangeGranularity: granularity },
        now,
    );

    const {
        dateRange: _droppedDateRange,
        singleDate: _droppedSingleDate,
        ...settings
    } = rule.settings ?? {};

    return {
        ...rule,
        settings,
        // Dynamic-only constraint fields are owned by the (now stripped)
        // dynamic default; clear them like save-time fixed-mode normalization
        rollingMinAllowedMonths: undefined,
        enableDynamicMaxAllowedDate: undefined,
        minAllowedDate: minDate
            ? dayjs(minDate).format('YYYY-MM-DD')
            : undefined,
        maxAllowedDate: maxDate
            ? dayjs(maxDate).format('YYYY-MM-DD')
            : undefined,
    } as T;
};

/** 固定区间取值钳制的规则输入：BaseFilterRule 之外还需看板侧的日期约束字段。 */
export type FixedDateRangeClampRule = RuleDateBoundsInput & {
    values?: AnyType[];
};

/** 槽位是否有可钳制的取值（空串/undefined/null 视为单边区间，不钳）。 */
const isPopulatedSlot = (value: AnyType): boolean =>
    value != null && value !== '';

/**
 * 将固定区间取值钳制到规则自身的可选范围（含 rolling 下限），供
 * chip 展示（resolveDisplayValues）、查询参数（prepareDashboardFilterRuleForQuery）
 * 与跨 tab 同步写回（applySelectionValues）三条路径共用，保证三处口径一致。
 *
 * - 仅 IN_BETWEEN 且双端有值时钳制（D5：单边 / NOT_IN_BETWEEN / EQUALS 不夹，
 *   夹紧 NOT_IN_BETWEEN 会反转排除语义）
 * - 边界用 resolveRuleBounds 以运行时口径（applyDataAvailabilityDelay=true）解析
 * - 规则未配置任何边界（普通 explore 筛选器）时原引用透传，行为与现状一致
 */
export const clampFixedDateRangeValues = (
    rule: FixedDateRangeClampRule,
    values: AnyType[] | undefined,
    now: Date = new Date(),
): AnyType[] | undefined => {
    if (rule.operator !== FilterOperator.IN_BETWEEN) return values;
    if (values == null || values.length < 2) return values;
    if (!isPopulatedSlot(values[0]) || !isPopulatedSlot(values[1])) {
        return values;
    }
    const hasBoundsConfig =
        rule.minAllowedDate != null ||
        rule.maxAllowedDate != null ||
        rule.enableDynamicMaxAllowedDate === true ||
        rule.rollingMinAllowedMonths != null;
    if (!hasBoundsConfig) return values;

    const { minDate, maxDate } = resolveRuleBounds(rule, now);
    if (minDate == null && maxDate == null) return values;
    return clampDateRangeValuesToBounds(
        [values[0], values[1]],
        minDate,
        maxDate,
        rule.dateRangeGranularity ?? TimeFrames.DAY,
    );
};

/**
 * If the rule has a dynamic date range or single-date default, re-resolve
 * `values` from settings using the current date so the displayed chip label
 * always reflects "now" rather than the stale values saved at config time.
 * Returns the original `values` for non-dynamic rules.
 */
export const resolveDisplayValues = (
    rule: BaseFilterRule & {
        settings?: {
            dateRange?: DateRangeSetting;
            singleDate?: SingleDateSetting;
        };
        minAllowedDate?: string;
        maxAllowedDate?: string;
        dateRangeGranularity?: TimeFrames;
        enableDynamicMaxAllowedDate?: boolean;
        rollingMinAllowedMonths?: number;
    },
    now: Date = new Date(),
): AnyType[] | undefined => {
    if (isSingleDateDynamic(rule) && rule.operator === FilterOperator.EQUALS) {
        const resolved = resolveSingleDateValue(rule, now);
        return resolved != null ? [resolved] : rule.values;
    }
    if (!isDateRangeDynamic(rule)) {
        // 固定区间取值同样按可选范围钳制后展示，与查询/同步两条路径保持一致
        return clampFixedDateRangeValues(rule, rule.values, now);
    }
    const dr = rule.settings?.dateRange;
    if (!dr) return rule.values;
    const granularity = rule.dateRangeGranularity ?? TimeFrames.DAY;
    // 不做 null 预过滤：clamp 保留槽位结构，单边区间不塌缩（S1 契约）
    const resolved = resolveDateRangeValues(rule, granularity, now);
    const { minDate, maxDate } = resolveRuleBounds(rule, now);
    return clampDateRangeValuesToBounds(
        resolved,
        minDate,
        maxDate,
        granularity,
    );
};

/**
 * Returns a new rule with `values` re-resolved from dynamic settings if
 * present. Non-dynamic rules are returned as-is.
 */
export const resolveDynamicDateRangeRule = <
    T extends BaseFilterRule & {
        settings?: {
            dateRange?: DateRangeSetting;
            singleDate?: SingleDateSetting;
        };
    },
>(
    rule: T,
    now: Date = new Date(),
): T => {
    if (isSingleDateDynamic(rule) && rule.operator !== FilterOperator.EQUALS) {
        // Stale singleDate after operator change — drop without resolving
        return getSingleDateRuleWithFixedValues(rule);
    }
    if (!isDateRangeDynamic(rule) && !isSingleDateDynamic(rule)) return rule;
    const resolved = resolveDisplayValues(rule, now);
    if (resolved === rule.values) return rule;
    return { ...rule, values: resolved };
};

/**
 * 查询前解析动态日期并去掉动态 settings；固定区间取值按可选范围钳制
 * （现状只夹动态、固定值直接短路，导致存储的越界固定值原样进查询）。
 */
export const prepareDashboardFilterRuleForQuery = <
    T extends BaseFilterRule & {
        settings?: {
            dateRange?: DateRangeSetting;
            singleDate?: SingleDateSetting;
        };
    },
>(
    rule: T,
    now: Date = new Date(),
): T => {
    const resolved = resolveDynamicDateRangeRule(rule, now);
    const clampedValues = clampFixedDateRangeValues(
        resolved,
        resolved.values,
        now,
    );
    const clamped =
        clampedValues === resolved.values
            ? resolved
            : ({ ...resolved, values: clampedValues } as T);
    return getSingleDateRuleWithFixedValues(
        getDateRangeRuleWithFixedValues(clamped),
    );
};

const useValueAsString = () => {
    const { t } = useTranslation();
    const { formatRelativeTimeDisplay } = useUnitOfTimeLabels();

    return (
        filterType: FilterType,
        rule: BaseFilterRule,
        field?: Field | TableCalculation | CustomSqlDimension,
    ) => {
        const { operator } = rule;
        const values = resolveDisplayValues(rule);
        const firstValue = values?.[0];
        const secondValue = values?.[1];

        switch (filterType) {
            case FilterType.STRING:
            case FilterType.NUMBER:
                switch (operator) {
                    case FilterOperator.IN_BETWEEN:
                    case FilterOperator.NOT_IN_BETWEEN:
                        return `${firstValue || 0}, ${secondValue || 0}`;
                    default:
                        return values?.join(', ');
                }
            case FilterType.BOOLEAN:
                return values?.map(formatBoolean).join(', ');
            case FilterType.DATE:
                switch (operator) {
                    case FilterOperator.IN_THE_PAST:
                    case FilterOperator.NOT_IN_THE_PAST:
                    case FilterOperator.IN_THE_NEXT:
                    case FilterOperator.IN_THE_CURRENT:
                    case FilterOperator.NOT_IN_THE_CURRENT: {
                        const relativeDisplay = formatRelativeTimeDisplay(rule);
                        if (relativeDisplay) {
                            return relativeDisplay;
                        }
                        if (!isFilterRule(rule)) {
                            throw new Error('Invalid rule');
                        }
                        return `${firstValue ?? ''} ${
                            rule.settings?.unitOfTime ?? ''
                        }`.trim();
                    }
                    case FilterOperator.IN_BETWEEN: {
                        if (
                            isDimension(field) &&
                            isMomentInput(firstValue) &&
                            isMomentInput(secondValue) &&
                            field.type === DimensionType.DATE
                        ) {
                            const rangeSeparator = t(
                                'components_common_filters_inputs.date_range.and',
                            );
                            const interval = getEffectiveDateInterval(rule);
                            return `${formatDate(
                                firstValue as MomentInput,
                                interval,
                            )} ${rangeSeparator} ${formatDate(
                                secondValue as MomentInput,
                                interval,
                            )}`;
                        }
                        {
                            const rangeSeparator = t(
                                'components_common_filters_inputs.date_range.and',
                            );
                            return `${getLocalTimeDisplay(
                                firstValue as MomentInput,
                                false,
                            )} ${rangeSeparator} ${getLocalTimeDisplay(
                                secondValue as MomentInput,
                            )}`;
                        }
                    }
                    case FilterOperator.FROM_START_TO_LATEST_MONTH: {
                        const startDisplay =
                            isDimension(field) &&
                            isMomentInput(firstValue) &&
                            field.type === DimensionType.DATE
                                ? formatDate(
                                      firstValue as MomentInput,
                                      getEffectiveDateInterval(rule),
                                  )
                                : isMomentInput(firstValue)
                                ? getLocalTimeDisplay(
                                      firstValue as MomentInput,
                                      false,
                                  )
                                : String(firstValue ?? '');
                        return t(
                            'components_common_filters_inputs.to_latest_month_chip',
                            { start: startDisplay },
                        );
                    }
                    case FilterOperator.NULL:
                    case FilterOperator.NOT_NULL:
                    case FilterOperator.EQUALS:
                    case FilterOperator.NOT_EQUALS:
                    case FilterOperator.STARTS_WITH:
                    case FilterOperator.ENDS_WITH:
                    case FilterOperator.INCLUDE:
                    case FilterOperator.NOT_INCLUDE:
                    case FilterOperator.LESS_THAN:
                    case FilterOperator.LESS_THAN_OR_EQUAL:
                    case FilterOperator.GREATER_THAN:
                    case FilterOperator.GREATER_THAN_OR_EQUAL:
                        return values
                            ?.map((value) => {
                                const type = field
                                    ? isCustomSqlDimension(field)
                                        ? field.dimensionType
                                        : field.type
                                    : DimensionType.TIMESTAMP;
                                if (
                                    isDimension(field) &&
                                    isMomentInput(value) &&
                                    type === DimensionType.TIMESTAMP
                                ) {
                                    return getLocalTimeDisplay(value);
                                } else if (
                                    isDimension(field) &&
                                    isMomentInput(value) &&
                                    type === DimensionType.DATE
                                ) {
                                    return formatDate(
                                        value,
                                        getEffectiveDateInterval(rule),
                                    );
                                } else {
                                    return value;
                                }
                            })
                            .join(', ');
                    default:
                        return assertUnreachable(
                            operator as never,
                            `Unexpected operator: ${operator}`,
                        );
                }
            default:
                return assertUnreachable(
                    filterType as never,
                    `Unexpected filter type: ${filterType}`,
                );
        }
    };
};

const buildConditionalRuleLabel = (
    rule: BaseFilterRule,
    filterType: FilterType,
    fieldLabel: string,
    getFilterOperatorOptions: ReturnType<typeof useFilterOperatorOptions>,
    filterOperatorLabel: ReturnType<
        typeof useFilterOperatorLabel
    >['filterOperatorLabel'],
    getValueAsString: ReturnType<typeof useValueAsString>,
    formatRelativeTimeDisplay: ReturnType<
        typeof useUnitOfTimeLabels
    >['formatRelativeTimeDisplay'],
    field?: Field | TableCalculation | CustomSqlDimension,
): ConditionalRuleLabel => {
    const relativeDisplay = formatRelativeTimeDisplay(rule);
    if (relativeDisplay) {
        return {
            field: fieldLabel,
            operator: '',
            value: relativeDisplay,
        };
    }

    const operatorOptions = getFilterOperatorOptions(filterType);
    const operationLabel =
        operatorOptions.find((o) => o.value === rule.operator)?.label ||
        filterOperatorLabel[rule.operator];

    return {
        field: fieldLabel,
        operator: operationLabel,
        value: getValueAsString(filterType, rule, field),
    };
};

export const useConditionalRuleLabel = () => {
    const { filterOperatorLabel } = useFilterOperatorLabel();
    const { formatRelativeTimeDisplay } = useUnitOfTimeLabels();

    const getFilterOperatorOptions = useFilterOperatorOptions();
    const getValueAsString = useValueAsString();

    return (
        rule: BaseFilterRule,
        filterType: FilterType,
        label: string,
    ): ConditionalRuleLabel =>
        buildConditionalRuleLabel(
            rule,
            filterType,
            label,
            getFilterOperatorOptions,
            filterOperatorLabel,
            getValueAsString,
            formatRelativeTimeDisplay,
        );
};

export const useConditionalRuleLabelFromItem = () => {
    const { filterOperatorLabel } = useFilterOperatorLabel();
    const { formatRelativeTimeDisplay } = useUnitOfTimeLabels();

    const getFilterOperatorOptions = useFilterOperatorOptions();
    const getValueAsString = useValueAsString();

    return (
        rule: BaseFilterRule,
        item: FilterableItem,
    ): ConditionalRuleLabel => {
        const filterType = isFilterableItem(item)
            ? getFilterTypeFromItem(item)
            : FilterType.STRING;

        return buildConditionalRuleLabel(
            rule,
            filterType,
            isField(item) ? item.label : item.name,
            getFilterOperatorOptions,
            filterOperatorLabel,
            getValueAsString,
            formatRelativeTimeDisplay,
            item,
        );
    };
};

const tableLabelFromDashboardField = (f: DashboardFilterableField): string =>
    'tableLabel' in f && f.tableLabel !== undefined ? f.tableLabel : f.table;

export const getFilterRuleTables = (
    filterRule: BaseFilterRule,
    field: DashboardFilterableField,
    filterableFields: DashboardFilterableField[],
): string[] => {
    if (
        isDashboardFilterRule(filterRule) &&
        filterRule.tileTargets &&
        !isEmpty(filterRule.tileTargets)
    ) {
        return Object.values(filterRule.tileTargets).reduce<string[]>(
            (tables, tileTarget) => {
                const targetField = filterableFields.find(
                    (f) =>
                        tileTarget !== false &&
                        f.table === tileTarget.tableName &&
                        getItemId(f) === tileTarget.fieldId,
                );
                return targetField
                    ? uniq([
                          ...tables,
                          tableLabelFromDashboardField(targetField),
                      ])
                    : tables;
            },
            [],
        );
    }
    return [tableLabelFromDashboardField(field)];
};

export const formatDisplayValue = (value: string): string => {
    return value
        .replace(/^\s+|\s+$/g, (match) => '␣'.repeat(match.length))
        .replace(/\n/g, '↵');
};

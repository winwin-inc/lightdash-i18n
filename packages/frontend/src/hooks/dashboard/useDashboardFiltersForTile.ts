import {
    getDashboardFilterRulesForTileWithBackfill,
    type DashboardFilters,
} from '@lightdash/common';
import { useMemo } from 'react';
import { prepareDashboardFilterRuleForQuery } from '../../components/common/Filters/FilterInputs/utils';
import useDashboardContext from '../../providers/Dashboard/useDashboardContext';
import { emptyFilters } from './useDashboardFilters';

const useDashboardFiltersForTile = (tileUuid: string): DashboardFilters => {
    const dashboardFilters = useDashboardContext((c) => c.dashboardFilters);
    const dashboardTemporaryFilters = useDashboardContext(
        (c) => c.dashboardTemporaryFilters,
    );
    const isGlobalFilterEnabled = useDashboardContext(
        (c) => c.isGlobalFilterEnabled,
    );
    const filterableFieldsByTileUuid = useDashboardContext(
        (c) => c.filterableFieldsByTileUuid,
    );

    return useMemo(() => {
        if (!isGlobalFilterEnabled) return emptyFilters;

        const forQuery = (rule: (typeof dashboardFilters.dimensions)[number]) =>
            prepareDashboardFilterRuleForQuery(rule);

        return {
            dimensions: getDashboardFilterRulesForTileWithBackfill(
                tileUuid,
                [
                    ...dashboardFilters.dimensions,
                    ...(dashboardTemporaryFilters?.dimensions ?? []),
                ],
                filterableFieldsByTileUuid,
            ).map(forQuery),
            metrics: getDashboardFilterRulesForTileWithBackfill(
                tileUuid,
                [
                    ...dashboardFilters.metrics,
                    ...(dashboardTemporaryFilters?.metrics ?? []),
                ],
                filterableFieldsByTileUuid,
            ),
            tableCalculations: getDashboardFilterRulesForTileWithBackfill(
                tileUuid,
                [
                    ...dashboardFilters.tableCalculations,
                    ...(dashboardTemporaryFilters?.tableCalculations ?? []),
                ],
                filterableFieldsByTileUuid,
            ),
        };
    }, [
        tileUuid,
        dashboardFilters,
        dashboardTemporaryFilters,
        isGlobalFilterEnabled,
        filterableFieldsByTileUuid,
    ]);
};

export default useDashboardFiltersForTile;

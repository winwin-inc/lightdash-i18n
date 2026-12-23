import {
    getDashboardFilterRulesForTileWithBackfill,
    type DashboardFilters,
} from '@lightdash/common';
import { useMemo } from 'react';
import { prepareDashboardFilterRuleForQuery } from '../../components/common/Filters/FilterInputs/utils';
import useDashboardContext from '../../providers/Dashboard/useDashboardContext';

const useDashboardTabFiltersForTile = (
    tabUuid: string,
    tileUuid: string,
): DashboardFilters => {
    // getMergedFiltersForTab already includes tab temporary filters
    // and honors global/tab enable flags.
    const tabFilters = useDashboardContext((c) =>
        c.getMergedFiltersForTab(tabUuid),
    );
    const filterableFieldsByTileUuid = useDashboardContext(
        (c) => c.filterableFieldsByTileUuid,
    );

    return useMemo(() => {
        const forQuery = (rule: (typeof tabFilters.dimensions)[number]) =>
            prepareDashboardFilterRuleForQuery(rule);

        return {
            dimensions: getDashboardFilterRulesForTileWithBackfill(
                tileUuid,
                tabFilters.dimensions,
                filterableFieldsByTileUuid,
            ).map(forQuery),
            metrics: getDashboardFilterRulesForTileWithBackfill(
                tileUuid,
                tabFilters.metrics,
                filterableFieldsByTileUuid,
            ),
            tableCalculations: getDashboardFilterRulesForTileWithBackfill(
                tileUuid,
                tabFilters.tableCalculations,
                filterableFieldsByTileUuid,
            ),
        };
    }, [tileUuid, tabFilters, filterableFieldsByTileUuid]);
};

export default useDashboardTabFiltersForTile;

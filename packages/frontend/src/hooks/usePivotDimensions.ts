import { type MetricQuery } from '@lightdash/common';
import { useMemo, useState } from 'react';

type PivotDimensionsQuery = Pick<MetricQuery, 'dimensions'>;

/**
 * Validate the configured pivot dimensions against the query that produced
 * the current results. Returns `undefined` when none of them is a dimension
 * of that query (i.e. the chart is not pivoted), or when there is no query to
 * validate against yet.
 */
export const getValidPivotDimensions = (
    pivotDimensions: string[] | undefined,
    metricQuery: PivotDimensionsQuery | undefined,
): string[] | undefined => {
    if (!metricQuery) return undefined;
    const { dimensions: availableDimensions } = metricQuery;

    if (
        pivotDimensions &&
        pivotDimensions.some((key) => availableDimensions.includes(key))
    ) {
        return pivotDimensions.filter((key) =>
            availableDimensions.includes(key),
        );
    }
    return undefined;
};

export type PivotDimensionsPropagation = {
    /** Whether the editor's pivotConfig should be overwritten at all. */
    shouldPropagate: boolean;
    /** The validated pivot dimensions to write (`undefined` = not pivoted). */
    validPivotDimensions: string[] | undefined;
};

/**
 * Decide what to propagate to the editor's `pivotConfig` after results
 * changed.
 *
 * Validation must run against the same metricQuery that was confirmed to
 * belong to the query being edited (`resultsMetricQuery`), never against the
 * hook's own input: that input may still be the previous results, or nothing
 * at all on the first frame, and propagating `undefined` merely because the
 * validation input is not ready yet wipes a saved pivotConfig (and it gets
 * persisted on the next save).
 */
export const resolvePivotDimensionsPropagation = ({
    resultsMatchEditingQuery,
    resultsMetricQuery,
    pivotDimensions,
}: {
    resultsMatchEditingQuery: boolean;
    resultsMetricQuery: PivotDimensionsQuery | undefined;
    pivotDimensions: string[] | undefined;
}): PivotDimensionsPropagation => {
    if (!resultsMatchEditingQuery || !resultsMetricQuery) {
        return { shouldPropagate: false, validPivotDimensions: undefined };
    }
    return {
        shouldPropagate: true,
        validPivotDimensions: getValidPivotDimensions(
            pivotDimensions,
            resultsMetricQuery,
        ),
    };
};

const usePivotDimensions = (
    initialPivotDimensions: string[] | undefined,
    metricQuery?: MetricQuery,
) => {
    const [dirtyPivotDimensions, setPivotDimensions] = useState(
        initialPivotDimensions,
    );

    const validPivotDimensions = useMemo(
        () => getValidPivotDimensions(dirtyPivotDimensions, metricQuery),
        [metricQuery, dirtyPivotDimensions],
    );

    return {
        validPivotDimensions,
        dirtyPivotDimensions,
        setPivotDimensions,
    };
};

export default usePivotDimensions;

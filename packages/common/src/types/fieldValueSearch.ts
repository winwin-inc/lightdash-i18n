import type { ParametersValuesMap } from './parameters';

/**
 * Identifies a dimension/metric field of an explore for a value search.
 */
export type ExecuteAsyncFieldValueSearchRequestParams = {
    table: string;
    fieldId: string;
    search: string;
    limit?: number;
    filters?: unknown;
    forceRefresh?: boolean;
    invalidateCache?: boolean;
    parameters?: ParametersValuesMap;
};

/**
 * Kicked-off field value search. The values themselves are read through the
 * async query results endpoints (GET /query/{queryUuid} or
 * /query/{queryUuid}/results), like every other query in this API family.
 */
export type ApiExecuteAsyncFieldValueSearchResults = {
    queryUuid: string;
    valueFieldId: string;
    labelFieldId: string | null;
};

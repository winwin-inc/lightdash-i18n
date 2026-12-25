import { convertFieldRefToFieldId } from '@lightdash/common';

/**
 * Whether a `${...}` reference in custom SQL dimension SQL points at the
 * dimension's own table. The backend resolves `${TABLE}` to the quoted table
 * alias (ExploreCompiler.compileDimensionReference), so it is always valid.
 */
const isCurrentTableReference = (ref: string): boolean => ref === 'TABLE';

/**
 * Field id targeted by a `${...}` reference in custom SQL dimension SQL, or
 * null when the reference is the `${TABLE}` alias rather than a field.
 *
 * Mirrors the backend: a bare `${field}` resolves against the dimension's own
 * table (ExploreCompiler.getParsedReference); `${table.field}` is taken as-is.
 * Never throws - malformed references yield an id no explore contains.
 */
export const getCustomDimensionReferenceFieldId = (
    ref: string,
    currentTable: string,
): string | null =>
    isCurrentTableReference(ref)
        ? null
        : convertFieldRefToFieldId(ref, currentTable);

/**
 * Whether the backend compiler can resolve a `${...}` reference at all:
 * `${TABLE}`, `${field}` or `${table.field}`. References with more than two
 * segments are rejected by ExploreCompiler.getParsedReference.
 */
export const isResolvableCustomDimensionReference = (ref: string): boolean =>
    isCurrentTableReference(ref) || ref.split('.').length <= 2;

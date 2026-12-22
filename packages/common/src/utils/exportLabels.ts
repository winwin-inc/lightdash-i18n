import { isField, type Item, type ItemsMap } from '../types/field';
import { getItemLabelWithoutTableName } from './item';

/**
 * Column header used by every download (CSV / XLSX / Google Sheets).
 *
 * It mirrors the on-screen table header rule (frontend `getDataAndColumns`):
 * a custom column label that starts with `"<tableLabel> "` has that prefix
 * removed first, and the table label is put back only when "show table names"
 * is on. Custom labels used to be passed through verbatim, so a label saved
 * while the option was on leaked the table name into the file even though the
 * chart on screen did not show it.
 *
 * Apply it once per download: feeding an already-normalized label back in
 * strips a second (legitimate) table-name prefix.
 *
 * Returns `undefined` when both the item and the custom label are unknown, so
 * callers can fall back to the raw field id.
 */
export const getExportItemLabel = (
    item: Item | undefined,
    customLabel: string | undefined,
    showTableNames: boolean,
): string | undefined => {
    if (!item) return customLabel || undefined;

    if (isField(item)) {
        const tablePrefix = `${item.tableLabel} `;
        const label = customLabel?.startsWith(tablePrefix)
            ? customLabel.slice(tablePrefix.length)
            : customLabel || item.label;
        return showTableNames ? `${item.tableLabel} ${label}` : label;
    }

    // Custom dimensions / table calculations never carry a table name.
    return customLabel || getItemLabelWithoutTableName(item);
};

/**
 * Custom labels for pivot exports. Pivot exporters read `customLabels[fieldId]`
 * first and otherwise fall back to the bare field label, without knowing about
 * "show table names" - so labels are normalized here and, when table names are
 * shown, every field without a custom label gets one that carries its table
 * label (what the on-screen pivot header shows). Fields missing from `itemsMap`
 * are left untouched.
 *
 * Only hand the result to pivot exporters; the regular CSV/XLSX paths apply
 * {@link getExportItemLabel} themselves.
 */
export const normalizeExportCustomLabels = (
    customLabels: Record<string, string> | undefined,
    itemsMap: ItemsMap | undefined,
    showTableNames: boolean,
): Record<string, string> => {
    const normalized = Object.fromEntries(
        Object.entries(customLabels ?? {}).map(([fieldId, label]) => {
            const item = itemsMap?.[fieldId];
            return [
                fieldId,
                item
                    ? getExportItemLabel(item, label, showTableNames) ?? label
                    : label,
            ];
        }),
    );

    if (!showTableNames || !itemsMap) return normalized;

    const hasCustomLabel = (fieldId: string) =>
        Object.prototype.hasOwnProperty.call(customLabels ?? {}, fieldId);

    return {
        ...Object.fromEntries(
            Object.entries(itemsMap).flatMap(([fieldId, item]) => {
                if (!isField(item) || hasCustomLabel(fieldId)) return [];
                const label = getExportItemLabel(item, undefined, true);
                return label ? [[fieldId, label]] : [];
            }),
        ),
        ...normalized,
    };
};

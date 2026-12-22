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
 * Returns `undefined` when both the item and the custom label are unknown, so
 * callers can fall back to the raw field id.
 */
export const getExportItemLabel = (
    item: Item | undefined,
    customLabel: string | undefined,
    showTableNames: boolean,
): string | undefined => {
    if (!item) return customLabel;

    if (isField(item)) {
        const tablePrefix = `${item.tableLabel} `;
        const label =
            customLabel?.startsWith(tablePrefix)
                ? customLabel.slice(tablePrefix.length)
                : (customLabel ?? item.label);
        return showTableNames ? `${item.tableLabel} ${label}` : label;
    }

    // Custom dimensions / table calculations never carry a table name.
    return customLabel || getItemLabelWithoutTableName(item);
};

/**
 * Rewrites custom labels with {@link getExportItemLabel} so they can be handed
 * verbatim to exporters that do not know about "show table names" (pivot
 * exports read `customLabels[fieldId]` first). Idempotent: labels that already
 * match the rule are returned unchanged. Fields missing from `itemsMap` are
 * left untouched.
 */
export const normalizeExportCustomLabels = (
    customLabels: Record<string, string> | undefined,
    itemsMap: ItemsMap | undefined,
    showTableNames: boolean,
): Record<string, string> =>
    Object.fromEntries(
        Object.entries(customLabels ?? {}).map(([fieldId, label]) => {
            const item = itemsMap?.[fieldId];
            return [
                fieldId,
                item
                    ? (getExportItemLabel(item, label, showTableNames) ?? label)
                    : label,
            ];
        }),
    );

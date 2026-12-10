/**
 * stub：替换 packages/frontend/src/hooks/useServerOrClientFeatureFlag.ts
 *
 * FilterDateTimePicker 用 useServerFeatureFlag(FeatureFlags.EnableTimezoneSupport)
 * 决定是否做时区换算；spike 里一律当作「未开启」。
 */
export const useServerFeatureFlag = (
    _featureFlagId: string,
    _options?: { retry?: number | boolean },
): { data: undefined } => ({ data: undefined });

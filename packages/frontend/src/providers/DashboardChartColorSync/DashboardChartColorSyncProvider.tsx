import { ECHARTS_DEFAULT_COLORS } from '@lightdash/common';
import {
    useCallback,
    useMemo,
    useRef,
    useState,
    type FC,
    type PropsWithChildren,
} from 'react';
import { useOrganization } from '../../hooks/organization/useOrganization';
import {
    appendDashboardUnknownHashColors,
    assignKnownHashColors,
    dedupeColorAssignments,
} from '../../hooks/useChartColorConfig/hashColorAssignment';
import { useDashboardColorSyncMap } from '../../hooks/useChartColorConfig/useDashboardColorSyncMap';
import { reconcileColorPalette } from '../../pages/palettePresets';
import useDashboardContext from '../Dashboard/useDashboardContext';
import DashboardChartColorSyncContext, {
    type DashboardChartColorSyncContextValue,
} from './context';

type DashboardChartColorSyncProviderProps = {
    /** 覆盖已保存的 syncChartColors，用于编辑态即时预览 */
    enabled?: boolean;
    colorPalette?: string[];
    syncChartTileUuids?: string[];
};

const EMPTY_SYNC_TILE_UUIDS: string[] = [];
const EMPTY_APPENDED: Record<string, string> = {};

const DashboardChartColorSyncProvider: FC<
    PropsWithChildren<DashboardChartColorSyncProviderProps>
> = ({ children, enabled, colorPalette, syncChartTileUuids }) => {
    const dashboard = useDashboardContext((c) => c.dashboard);
    const tiles = useDashboardContext((c) => c.dashboardTiles);
    const { data: organization } = useOrganization();

    const resolvedEnabled =
        enabled ?? dashboard?.config?.syncChartColors ?? false;
    const resolvedTileUuids =
        syncChartTileUuids ??
        dashboard?.config?.syncChartTileUuids ??
        EMPTY_SYNC_TILE_UUIDS;
    // 读路径对账：用旧色值保存的看板色板映射到预设当前色值，
    // 否则清洗后的 dataMatrix 不会对老看板生效（见 palettePresets.ts）
    const paletteFromPropsOrConfig = reconcileColorPalette(
        colorPalette ?? dashboard?.config?.colorPalette,
    );
    const resolvedPalette =
        paletteFromPropsOrConfig && paletteFromPropsOrConfig.length > 0
            ? paletteFromPropsOrConfig
            : (organization?.chartColors ?? ECHARTS_DEFAULT_COLORS);

    const { manualColors, knownColorKeys, chartColorKeyGroups } =
        useDashboardColorSyncMap({
            tiles,
            enabled: resolvedEnabled,
            syncChartTileUuids: resolvedTileUuids,
        });

    // 去重让共享表全局两两不重复：不同共现组的已知系列可能拿到同一颜色，
    // 同一张图若同时出现这些名字就会同色冲突（合并表是唯一取色来源后必须保证）。
    const knownHashAssignments = useMemo(
        () =>
            dedupeColorAssignments(
                assignKnownHashColors(
                    knownColorKeys,
                    resolvedPalette,
                    {},
                    chartColorKeyGroups,
                ),
                resolvedPalette,
            ),
        [knownColorKeys, resolvedPalette, chartColorKeyGroups],
    );

    const knownStoreKey = useMemo(
        () =>
            `${resolvedPalette.join(',')}|${JSON.stringify(
                knownHashAssignments,
            )}`,
        [knownHashAssignments, resolvedPalette],
    );

    const [storeKey, setStoreKey] = useState(knownStoreKey);
    const [appendedAssignments, setAppendedAssignments] =
        useState<Record<string, string>>(EMPTY_APPENDED);
    const appendedRef = useRef(appendedAssignments);

    const shouldResetAppended = storeKey !== knownStoreKey;
    if (shouldResetAppended) {
        setStoreKey(knownStoreKey);
        setAppendedAssignments(EMPTY_APPENDED);
        appendedRef.current = EMPTY_APPENDED;
    }
    const effectiveAppended = shouldResetAppended
        ? EMPTY_APPENDED
        : appendedAssignments;

    const registerVisibleColorKeys = useCallback(
        (keys: string[]) => {
            const next = appendDashboardUnknownHashColors(
                keys,
                resolvedPalette,
                knownHashAssignments,
                appendedRef.current,
            );
            if (next === appendedRef.current) return;
            appendedRef.current = next;
            setAppendedAssignments(next);
        },
        [knownHashAssignments, resolvedPalette],
    );

    const hashAssignments = useMemo(
        () =>
            Object.keys(effectiveAppended).length === 0
                ? knownHashAssignments
                : { ...knownHashAssignments, ...effectiveAppended },
        [effectiveAppended, knownHashAssignments],
    );

    const value: DashboardChartColorSyncContextValue = useMemo(
        () => ({
            enabled: resolvedEnabled,
            colorPalette: resolvedPalette,
            syncChartTileUuids: resolvedTileUuids,
            manualColors,
            knownColorKeys,
            knownHashAssignments,
            hashAssignments,
            registerVisibleColorKeys,
        }),
        [
            resolvedEnabled,
            resolvedPalette,
            resolvedTileUuids,
            manualColors,
            knownColorKeys,
            knownHashAssignments,
            hashAssignments,
            registerVisibleColorKeys,
        ],
    );

    return (
        <DashboardChartColorSyncContext.Provider value={value}>
            {children}
        </DashboardChartColorSyncContext.Provider>
    );
};

export default DashboardChartColorSyncProvider;

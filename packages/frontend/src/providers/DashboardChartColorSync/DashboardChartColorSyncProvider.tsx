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
    assignColorSyncGroup,
    assignKnownHashColors,
} from '../../hooks/useChartColorConfig/hashColorAssignment';
import { normalizeColorSyncKeys } from '../../hooks/useChartColorConfig/colorSyncKeys';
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

    // 已知系列按「保存图表内的共现分组」着色：分组内互斥即可，不要求全看板
    // 唯一（品牌分析等看板可有上千个系列名，候选色有限，全局唯一会耗尽候选）。
    const knownHashAssignments = useMemo(
        () =>
            assignKnownHashColors(
                knownColorKeys,
                resolvedPalette,
                {},
                chartColorKeyGroups,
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
    /** 运行时注册的共现分组（可见系列集合），跨 Tab / 筛选保留，只增不删 */
    const runtimeGroupsRef = useRef<string[][]>([]);

    const shouldResetAppended = storeKey !== knownStoreKey;
    if (shouldResetAppended) {
        setStoreKey(knownStoreKey);
        setAppendedAssignments(EMPTY_APPENDED);
        appendedRef.current = EMPTY_APPENDED;
        runtimeGroupsRef.current = [];
    }
    const effectiveAppended = shouldResetAppended
        ? EMPTY_APPENDED
        : appendedAssignments;

    const registerVisibleColorKeys = useCallback(
        (keys: string[]) => {
            const group = normalizeColorSyncKeys(keys);
            if (group.length === 0) return;
            const sig = group.join('\u0001');
            const runtimeGroups = runtimeGroupsRef.current;
            if (
                !runtimeGroups.some(
                    (registered) =>
                        registered.join('\u0001') === sig,
                )
            ) {
                runtimeGroups.push(group);
            }
            const currentTable =
                Object.keys(appendedRef.current).length === 0
                    ? knownHashAssignments
                    : { ...knownHashAssignments, ...appendedRef.current };
            const nextTable = assignColorSyncGroup({
                groupKeys: group,
                assignments: currentTable,
                chartGroups: [...chartColorKeyGroups, ...runtimeGroups],
                colorPalette: resolvedPalette,
            });
            if (nextTable === currentTable) return;
            // 只保存与 known 不同的部分（新名字 + 冲突重分配覆盖）
            const nextOverrides: Record<string, string> = {};
            Object.entries(nextTable).forEach(([key, color]) => {
                if (knownHashAssignments[key] !== color) {
                    nextOverrides[key] = color;
                }
            });
            if (
                Object.keys(nextOverrides).length ===
                    Object.keys(appendedRef.current).length &&
                Object.entries(nextOverrides).every(
                    ([key, color]) => appendedRef.current[key] === color,
                )
            ) {
                return;
            }
            appendedRef.current = nextOverrides;
            setAppendedAssignments(nextOverrides);
        },
        [knownHashAssignments, resolvedPalette, chartColorKeyGroups],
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

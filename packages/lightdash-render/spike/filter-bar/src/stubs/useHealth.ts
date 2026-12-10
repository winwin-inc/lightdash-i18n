/**
 * stub：替换 packages/frontend/src/hooks/health/useHealth.tsx
 *
 * 前端原实现 = react-query useQuery(['health']) → GET /health，
 * 只会用到 healthData?.hasCacheAutocompleResults（FilterStringAutoComplete.tsx:108）。
 * spike 里固定返回 true（= 有缓存结果，渲染「已缓存」提示行）。
 */
export type SpikeHealthData = {
    hasCacheAutocompleResults: boolean;
};

const useHealth = (): { data: SpikeHealthData } => ({
    data: { hasCacheAutocompleResults: true },
});

export default useHealth;

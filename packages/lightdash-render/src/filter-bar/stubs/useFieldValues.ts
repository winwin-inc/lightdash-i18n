import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { useMountOptions } from '../mount-context';

/**
 * stub：替换 packages/frontend/src/hooks/useFieldValues.ts
 *
 * 前端原实现：react-query useQuery(['project', projectId, table, field, 'search', q, …])
 * → POST /projects/{p}/field/{fieldId}/search，debounce 500ms，结果并集累积到 Set。
 * 它把 ee/providers/Embed/useEmbed（react-router）、api.ts、react-use 一起拖进来。
 *
 * 这里用 mount options 的 searchCandidates(fieldId, q) 复刻「同形返回值」：
 *   { isInitialLoading, results: Set<string>, refreshedAt, refetch, error, isError }
 */
export const MAX_AUTOCOMPLETE_RESULTS = 50;
export const MAX_SELECT_ALL_LIMIT = 500;

export type SpikeFieldValuesResult = {
    isInitialLoading: boolean;
    results: Set<string>;
    refreshedAt: Date;
    refetch: () => Promise<unknown>;
    error: { error: { message: string } } | null;
    isError: boolean;
};

const DEBOUNCE_MS = 300;

export const useFieldValues = (
    search: string,
    initialData: string[],
    projectId: string | undefined,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    field: any,
    filterId: string | undefined,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    _filters: any,
    debounce = true,
    _forceRefresh = false,
): SpikeFieldValuesResult => {
    const { searchCandidates } = useMountOptions();
    const [results, setResults] = useState<Set<string>>(
        () => new Set([...initialData]),
    );
    const [isFetching, setIsFetching] = useState(false);
    // 与 react-query 口径一致：isInitialLoading = isFetching && isLoading（只在「还没有任何数据」的
    // 那一次请求时为 true）；refetch 不该让控件转圈
    const [hasLoaded, setHasLoaded] = useState(false);
    const [refreshedAt, setRefreshedAt] = useState(new Date());
    const [error, setError] = useState<{ error: { message: string } } | null>(
        null,
    );
    const [isError, setIsError] = useState(false);

    // 优先用适配层挂在字段对象上的 `fieldId`（规则自己的 fieldId）；没有才按 `表名_字段名` 拼
    const fieldId = useMemo(() => {
        if (field && typeof field === 'object' && typeof field.fieldId === 'string') {
            return field.fieldId;
        }
        if (field && typeof field === 'object' && field.table && field.name) {
            return `${field.table}_${field.name}`;
        }
        return filterId ?? '';
    }, [field, filterId]);

    const requestSeq = useRef(0);

    const run = useCallback(
        async (q: string) => {
            if (!projectId) return;
            const seq = requestSeq.current + 1;
            requestSeq.current = seq;
            setIsFetching(true);
            try {
                const found = await searchCandidates(fieldId, q);
                if (seq !== requestSeq.current) return; // 过期请求丢弃
                setResults((old) => new Set([...old, ...found]));
                setHasLoaded(true);
                setRefreshedAt(new Date());
                setError(null);
                setIsError(false);
            } catch (e) {
                if (seq !== requestSeq.current) return;
                setError({
                    error: {
                        message:
                            e instanceof Error ? e.message : String(e),
                    },
                });
                setIsError(true);
            } finally {
                if (seq === requestSeq.current) setIsFetching(false);
            }
        },
        [fieldId, projectId, searchCandidates],
    );

    useEffect(() => {
        const timer = setTimeout(
            () => {
                void run(search);
            },
            debounce ? DEBOUNCE_MS : 0,
        );
        return () => clearTimeout(timer);
    }, [debounce, run, search]);

    const refetch = useCallback(async () => {
        await run(search);
    }, [run, search]);

    return {
        isInitialLoading: isFetching && !hasLoaded,
        results,
        refreshedAt,
        refetch,
        error,
        isError,
    };
};

export default useFieldValues;

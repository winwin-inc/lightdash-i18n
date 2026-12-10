import { createContext, useContext } from 'react';
import type { MountOptions } from './types';

/**
 * 把 `mount()` 的 options 传给树内组件与被替换掉的前端 hook（`stubs/useFieldValues`），
 * 前端源码因此一行不用改。
 */
export const MountOptionsContext = createContext<MountOptions | undefined>(undefined);

export const useMountOptions = (): MountOptions => {
    const options = useContext(MountOptionsContext);
    if (!options) {
        throw new Error('LightdashFilterBar：mount options 缺失（组件只能在 mount() 渲染的树里使用）');
    }
    return options;
};

import { createContext, useContext } from 'react';

import type { MountOptions } from './types';

/**
 * spike 内部用的 React context：把 mount options 传给被 stub 掉的前端 hook
 * （useFieldValues 等），从而在不改动前端源码的前提下替换数据来源。
 */
export const SpikeOptionsContext = createContext<MountOptions | undefined>(
    undefined,
);

export const useSpikeOptions = (): MountOptions => {
    const options = useContext(SpikeOptionsContext);
    if (!options) {
        throw new Error(
            'SpikeOptionsContext is missing — mount() must render inside SpikeOptionsContext.Provider',
        );
    }
    return options;
};

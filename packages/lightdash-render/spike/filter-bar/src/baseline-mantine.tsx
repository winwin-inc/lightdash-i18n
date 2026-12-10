import { MantineProvider, MultiSelect } from '@mantine/core';
import { MonthPickerInput } from '@mantine/dates';
import { createRoot } from 'react-dom/client';

/**
 * 体积基线 (b)：react + react-dom + @mantine/core（MantineProvider / MultiSelect）
 * + @mantine/dates（MonthPickerInput）。
 * Mantine v6 的样式是 emotion 运行时注入，没有独立 styles.css。
 */
export const mount = (el: HTMLElement) => {
    const root = createRoot(el);
    root.render(
        <MantineProvider>
            <div className="baseline">
                <MultiSelect data={['a', 'b']} value={['a']} />
                <MonthPickerInput value={null} onChange={() => {}} />
            </div>
        </MantineProvider>,
    );
    return {
        destroy: () => root.unmount(),
    };
};

export default mount;

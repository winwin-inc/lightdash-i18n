import { createRoot } from 'react-dom/client';

/**
 * 体积基线 (a)：只有 react + react-dom（空页）。
 */
export const mount = (el: HTMLElement) => {
    const root = createRoot(el);
    root.render(<div className="baseline">baseline</div>);
    return {
        destroy: () => root.unmount(),
    };
};

export default mount;

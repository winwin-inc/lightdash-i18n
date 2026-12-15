import i18next from 'i18next';
import { initReactI18next } from 'react-i18next';

/**
 * 构建时由 `scripts/filter-bar.mjs` 注入：只含闭包实际用到的 key 的中文语言包（JSON 字符串）。
 * 直接用 tsx 跑（单测 / 开发态）时没有这个全局，退回空语言包。
 */
declare const __FILTER_BAR_I18N__: string;

const parseResources = (): Record<string, unknown> => {
    try {
        return JSON.parse(__FILTER_BAR_I18N__);
    } catch {
        return {};
    }
};

/**
 * 进程内只初始化一次；重复 mount 只在语言变化时切换。
 * 语言包只带中文（dev 是内部中文环境，设计 §3.5.1 明确不做 i18n）。
 */
export const initI18n = (locale = 'zh'): typeof i18next => {
    if (!i18next.isInitialized) {
        i18next.use(initReactI18next).init({
            lng: locale,
            fallbackLng: 'zh',
            initImmediate: false,
            resources: { zh: { translation: parseResources() } },
            interpolation: { escapeValue: false },
            react: { useSuspense: false },
        });
    } else if (i18next.language !== locale) {
        void i18next.changeLanguage(locale);
    }
    return i18next;
};

export default initI18n;

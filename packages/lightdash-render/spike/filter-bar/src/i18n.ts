import i18next from 'i18next';
import { initReactI18next } from 'react-i18next';

import zhResources from './generated/zh-subset.json';

/**
 * spike 的 i18n 初始化：只装「闭包实际用到的 key」的 zh 语言包。
 *
 * 前端正式初始化在 packages/frontend/src/plugins/i18n.ts（i18next-http-backend
 * 从 /locales/{lang}/{ns}.json 懒加载）；spike 里没有后端，直接内联 JSON 子集。
 * 语言包结构与前端一致：顶层 = key 的第一段，其余按点分层嵌套。
 */
export const initI18n = (locale = 'zh') => {
    if (i18next.isInitialized) {
        void i18next.changeLanguage(locale);
        return i18next;
    }
    i18next.use(initReactI18next).init({
        lng: locale,
        fallbackLng: 'zh',
        initImmediate: false,
        resources: {
            zh: { translation: zhResources },
        },
        interpolation: { escapeValue: false },
        react: { useSuspense: false },
    });
    return i18next;
};

export default initI18n;

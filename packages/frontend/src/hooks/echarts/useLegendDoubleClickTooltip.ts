import { px, useMantineTheme } from '@mantine/core';
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';

/**
 * 图例上的「双击图例」操作提示气泡。
 *
 * 返回值必须是引用稳定的：它会进入图表最终 option（`legend.tooltip`），
 * 而 `SimpleChart` 以 `notMerge` 方式把 option 交给 echarts-for-react——
 * 该库用深比较判断 option 是否变化，函数只按引用比较。这里每次渲染都返回
 * 新对象的话，option 每次都是「已变化」，任何一次重渲染（例如看板筛选状态
 * 更新）都会让所有已挂载图表（含隐藏 Tab）整图 `setOption` 重建，系列多的
 * 图会直接卡住主线程。只在主题或语言变化时才产生新对象。
 */
export const useLegendDoubleClickTooltip = () => {
    const theme = useMantineTheme();
    const { t } = useTranslation();

    return useMemo(
        () => ({
            tooltip: {
                show: true,
                borderColor: theme.colors.gray[2],
                borderWidth: 1,
                textStyle: {
                    color: theme.colors.gray[6],
                    fontSize: 12,
                    fontWeight: 400,
                },
                padding: [px(theme.spacing.two), px(theme.spacing.xxs)],
                extraCssText: `box-shadow: ${theme.shadows.subtle};`,
                formatter: () => {
                    return t(
                        'components_visualization_configs_chart.legend.interaction_hint',
                    );
                },
            },
        }),
        [theme, t],
    );
};

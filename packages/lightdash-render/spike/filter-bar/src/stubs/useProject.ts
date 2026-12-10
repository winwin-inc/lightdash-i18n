/**
 * stub：替换 packages/frontend/src/hooks/useProject.ts
 *
 * 前端原实现是 react-query + useToaster + useActiveJob 的重模块（图省事引入
 * 几十个 ProjectConnection/warehouse 表单文件）。FilterDateTimePicker 只用到
 * project?.useProjectTimezoneInFilters（以及 project?.queryTimezone）。
 * spike 里返回 useProjectTimezoneInFilters=false（= 不做项目时区换算）。
 */
export type SpikeProject = {
    uuid: string;
    useProjectTimezoneInFilters: boolean;
    queryTimezone: string;
};

export const useProject = (
    uuid?: string,
): { data: SpikeProject | undefined } => ({
    data: uuid
        ? {
              uuid,
              useProjectTimezoneInFilters: false,
              queryTimezone: 'UTC',
          }
        : undefined,
});

export default useProject;

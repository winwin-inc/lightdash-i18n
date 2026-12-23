/* eslint-disable no-await-in-loop */
import {
    AuthorizationError,
    ContentType,
    getErrorMessage,
    ParameterError,
} from '@lightdash/common';
import { getConfig } from '../config';
import GlobalState from '../globalState';
import * as styles from '../styles';
import {
    getChartReferences,
    listContentUuidsBySlug,
} from './contentApi';
import { checkLightdashVersion, lightdashApi } from './dbt/apiClient';

export type DeleteHandlerOptions = {
    verbose: boolean;
    charts: string[];
    dashboards: string[];
    force: boolean;
    project?: string;
};

type DeleteOutcome = {
    deleted: string[];
    failed: { slug: string; reason: string }[];
    skipped: { slug: string; reason: string }[];
};

const deleteChart = async (chartUuid: string) =>
    lightdashApi<undefined>({
        method: 'DELETE',
        url: `/api/v1/saved/${chartUuid}`,
        body: undefined,
    });

const deleteDashboard = async (dashboardUuid: string) =>
    lightdashApi<undefined>({
        method: 'DELETE',
        url: `/api/v1/dashboards/${dashboardUuid}`,
        body: undefined,
    });

/**
 * Deletes charts and dashboards from a project.
 *
 * The backend delete endpoints don't check whether a chart is still used by
 * a dashboard, so the command refuses to delete a referenced chart unless
 * `--force` is passed. This is a soft guard: it only looks at the dashboards
 * of the same project.
 */
export const deleteHandler = async (options: DeleteHandlerOptions): Promise<void> => {
    GlobalState.setVerbose(options.verbose);
    await checkLightdashVersion();

    const config = await getConfig();
    if (!config.context?.apiKey || !config.context.serverUrl) {
        throw new AuthorizationError(
            `Not logged in. Run 'lightdash login --help'`,
        );
    }

    const projectId = options.project || config.context.project;
    if (!projectId) {
        throw new Error(
            'No project selected. Run lightdash config set-project',
        );
    }

    if (options.charts.length === 0 && options.dashboards.length === 0) {
        throw new ParameterError(
            'Nothing to delete. Specify charts with --charts or dashboards with --dashboards',
        );
    }

    const outcome: DeleteOutcome = { deleted: [], failed: [], skipped: [] };

    if (options.charts.length > 0) {
        const chartUuids = await listContentUuidsBySlug(
            projectId,
            ContentType.CHART,
        );
        const references = options.force
            ? new Map<string, string[]>()
            : await getChartReferences(projectId);

        for (const slug of options.charts) {
            const chartUuid = chartUuids.get(slug);
            if (!chartUuid) {
                outcome.failed.push({
                    slug,
                    reason: 'not found in this project',
                });
                // eslint-disable-next-line no-continue
                continue;
            }

            const referencedBy = references.get(slug) ?? [];
            if (referencedBy.length > 0) {
                outcome.skipped.push({
                    slug,
                    reason: `referenced by dashboard(s): ${referencedBy.join(
                        ', ',
                    )}. Use --force to delete anyway`,
                });
                // eslint-disable-next-line no-continue
                continue;
            }

            try {
                await deleteChart(chartUuid);
                outcome.deleted.push(slug);
                console.info(styles.success(`Deleted chart "${slug}"`));
            } catch (error) {
                outcome.failed.push({
                    slug,
                    reason: getErrorMessage(error),
                });
            }
        }
    }

    if (options.dashboards.length > 0) {
        const dashboardUuids = await listContentUuidsBySlug(
            projectId,
            ContentType.DASHBOARD,
        );

        for (const slug of options.dashboards) {
            const dashboardUuid = dashboardUuids.get(slug);
            if (!dashboardUuid) {
                outcome.failed.push({
                    slug,
                    reason: 'not found in this project',
                });
                // eslint-disable-next-line no-continue
                continue;
            }

            try {
                await deleteDashboard(dashboardUuid);
                outcome.deleted.push(slug);
                console.info(styles.success(`Deleted dashboard "${slug}"`));
            } catch (error) {
                outcome.failed.push({
                    slug,
                    reason: getErrorMessage(error),
                });
            }
        }
    }

    outcome.skipped.forEach(({ slug, reason }) => {
        console.warn(styles.warning(`Skipped chart "${slug}": ${reason}`));
    });

    outcome.failed.forEach(({ slug, reason }) => {
        console.error(
            styles.error(`Failed to delete "${slug}": ${reason}`),
        );
    });

    console.info(`\nDeleted ${outcome.deleted.length} resources`);

    if (outcome.failed.length > 0 || outcome.skipped.length > 0) {
        process.exitCode = 1;
    }
};

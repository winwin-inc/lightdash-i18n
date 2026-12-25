/* eslint-disable no-await-in-loop */
import {
    ApiChartAsCodeListResponse,
    ApiContentResponse,
    ApiDashboardAsCodeListResponse,
    ChartAsCode,
    ContentType,
    DashboardAsCode,
} from '@lightdash/common';
import { lightdashApi } from './dbt/apiClient';

const CONTENT_PAGE_SIZE = 100;

/**
 * Lists every chart/dashboard of a project as a `slug -> uuid` map.
 *
 * The content as-code payloads don't carry the resource uuid (they are
 * portable on purpose), so any command that needs to hit a resource by id
 * (eg. delete) has to resolve the slug first.
 */
export const listContentUuidsBySlug = async (
    projectUuid: string,
    contentType: ContentType.CHART | ContentType.DASHBOARD,
): Promise<Map<string, string>> => {
    const slugToUuid = new Map<string, string>();
    let page = 1;
    let totalPageCount = 1;

    do {
        const params = new URLSearchParams({
            projectUuids: projectUuid,
            contentTypes: contentType,
            page: String(page),
            pageSize: String(CONTENT_PAGE_SIZE),
        });

        const response = await lightdashApi<
            ApiContentResponse['results']
        >({
            method: 'GET',
            url: `/api/v2/content?${params.toString()}`,
            body: undefined,
        });

        response.data.forEach((item) => {
            slugToUuid.set(item.slug, item.uuid);
        });

        totalPageCount = response.pagination?.totalPageCount ?? 1;
        page += 1;
    } while (page <= totalPageCount);

    return slugToUuid;
};

const getAsCodeBySlug = async <T>(
    type: 'charts' | 'dashboards',
    projectUuid: string,
    slug: string,
): Promise<T | undefined> => {
    const response = await lightdashApi<
        | ApiChartAsCodeListResponse['results']
        | ApiDashboardAsCodeListResponse['results']
    >({
        method: 'GET',
        url: `/api/v1/projects/${projectUuid}/code/${type}?ids=${encodeURIComponent(
            slug,
        )}`,
        body: undefined,
    });

    const results = 'charts' in response ? response.charts : response.dashboards;
    return results.find((item) => item.slug === slug) as T | undefined;
};

export const getChartAsCodeBySlug = (
    projectUuid: string,
    slug: string,
): Promise<ChartAsCode | undefined> =>
    getAsCodeBySlug<ChartAsCode>('charts', projectUuid, slug);

export const getDashboardAsCodeBySlug = (
    projectUuid: string,
    slug: string,
): Promise<DashboardAsCode | undefined> =>
    getAsCodeBySlug<DashboardAsCode>('dashboards', projectUuid, slug);

/**
 * Returns every dashboard of the project as code, following pagination.
 * Used to find out which dashboards reference a given chart.
 */
export const listDashboardAsCode = async (
    projectUuid: string,
): Promise<DashboardAsCode[]> => {
    const dashboards: DashboardAsCode[] = [];
    let offset = 0;
    let total = 0;

    do {
        const response = await lightdashApi<
            ApiDashboardAsCodeListResponse['results']
        >({
            method: 'GET',
            url: `/api/v1/projects/${projectUuid}/code/dashboards?offset=${offset}`,
            body: undefined,
        });

        dashboards.push(...response.dashboards);
        offset = response.offset;
        total = response.total;
    } while (offset < total);

    return dashboards;
};

/**
 * Pure helper: maps a chart slug to the slugs of the dashboards that
 * reference it.
 */
export const buildChartReferenceMap = (
    dashboards: DashboardAsCode[],
): Map<string, string[]> => {
    const references = new Map<string, string[]>();

    dashboards.forEach((dashboard) => {
        dashboard.tiles.forEach((tile) => {
            const chartSlug =
                'chartSlug' in tile.properties ? tile.properties.chartSlug : null;
            if (!chartSlug) return;
            const dashboardSlugs = references.get(chartSlug) ?? [];
            if (!dashboardSlugs.includes(dashboard.slug)) {
                dashboardSlugs.push(dashboard.slug);
            }
            references.set(chartSlug, dashboardSlugs);
        });
    });

    return references;
};

/**
 * Maps a chart slug to the slugs of the dashboards that reference it.
 */
export const getChartReferences = async (
    projectUuid: string,
): Promise<Map<string, string[]>> => {
    const dashboards = await listDashboardAsCode(projectUuid);
    return buildChartReferenceMap(dashboards);
};


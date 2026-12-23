/* eslint-disable no-await-in-loop */
import {
    ApiChartAsCodeListResponse,
    AuthorizationError,
    ChartAsCode,
    DashboardAsCode,
} from '@lightdash/common';
import { promises as fs } from 'fs';
import * as yaml from 'js-yaml';
import * as path from 'path';
import { getConfig } from '../config';
import GlobalState from '../globalState';
import * as styles from '../styles';
import {
    getChartAsCodeBySlug,
    getDashboardAsCodeBySlug,
    listDashboardAsCode,
} from './contentApi';
import { checkLightdashVersion, lightdashApi } from './dbt/apiClient';

export type DiffHandlerOptions = {
    verbose: boolean;
    charts: string[];
    dashboards: string[];
    path?: string;
    project?: string;
};

type DiffLine = {
    type: ' ' | '-' | '+';
    text: string;
};

const getDiffRoot = (customPath?: string): string => {
    if (customPath) {
        return path.isAbsolute(customPath)
            ? customPath
            : path.join(process.cwd(), customPath);
    }
    return path.join(process.cwd(), 'lightdash');
};

/**
 * Fields that change on every download/save and would otherwise show up as
 * noise in the diff.
 */
const VOLATILE_KEYS = ['downloadedAt', 'updatedAt', 'version'];

export const stripVolatileFields = (value: unknown): unknown => {
    if (Array.isArray(value)) {
        return value.map(stripVolatileFields);
    }
    if (value && typeof value === 'object') {
        const source = value as Record<string, unknown>;
        const result: Record<string, unknown> = {};
        Object.entries(source).forEach(([key, entry]) => {
            if (VOLATILE_KEYS.includes(key)) return;
            if (key === 'uuid') return;
            result[key] = stripVolatileFields(entry);
        });
        return result;
    }
    return value;
};

const toYaml = (value: unknown): string =>
    yaml.dump(stripVolatileFields(value), { quotingType: '"' });

/**
 * Line based diff. Common prefix/suffix are trimmed first, the remaining
 * block is compared with a classic LCS. Very large blocks fall back to a
 * plain remove/add block to keep the memory usage bounded.
 */
export const computeDiff = (
    localLines: string[],
    remoteLines: string[],
): DiffLine[] => {
    let start = 0;
    while (
        start < localLines.length &&
        start < remoteLines.length &&
        localLines[start] === remoteLines[start]
    ) {
        start += 1;
    }

    let localEnd = localLines.length;
    let remoteEnd = remoteLines.length;
    while (
        localEnd > start &&
        remoteEnd > start &&
        localLines[localEnd - 1] === remoteLines[remoteEnd - 1]
    ) {
        localEnd -= 1;
        remoteEnd -= 1;
    }

    const localBlock = localLines.slice(start, localEnd);
    const remoteBlock = remoteLines.slice(start, remoteEnd);
    const result: DiffLine[] = localLines
        .slice(0, start)
        .map((text) => ({ type: ' ' as const, text }));

    if (localBlock.length * remoteBlock.length <= 1_000_000) {
        const rows = localBlock.length + 1;
        const cols = remoteBlock.length + 1;
        const table = new Uint32Array(rows * cols);
        for (let i = localBlock.length - 1; i >= 0; i -= 1) {
            for (let j = remoteBlock.length - 1; j >= 0; j -= 1) {
                table[i * cols + j] =
                    localBlock[i] === remoteBlock[j]
                        ? table[(i + 1) * cols + j + 1] + 1
                        : Math.max(
                              table[(i + 1) * cols + j],
                              table[i * cols + j + 1],
                          );
            }
        }
        let i = 0;
        let j = 0;
        while (i < localBlock.length && j < remoteBlock.length) {
            if (localBlock[i] === remoteBlock[j]) {
                result.push({ type: ' ', text: localBlock[i] });
                i += 1;
                j += 1;
            } else if (table[(i + 1) * cols + j] >= table[i * cols + j + 1]) {
                result.push({ type: '-', text: localBlock[i] });
                i += 1;
            } else {
                result.push({ type: '+', text: remoteBlock[j] });
                j += 1;
            }
        }
        while (i < localBlock.length) {
            result.push({ type: '-', text: localBlock[i] });
            i += 1;
        }
        while (j < remoteBlock.length) {
            result.push({ type: '+', text: remoteBlock[j] });
            j += 1;
        }
    } else {
        localBlock.forEach((text) => result.push({ type: '-', text }));
        remoteBlock.forEach((text) => result.push({ type: '+', text }));
    }

    localLines.slice(localEnd).forEach((text) => result.push({ type: ' ', text }));

    return result;
};

const printDiff = (header: string, lines: DiffLine[]) => {
    console.info(`\n${header}`);
    lines.forEach(({ type, text }) => {
        if (type === ' ') {
            console.info(`  ${text}`);
        } else if (type === '-') {
            console.info(styles.error(`- ${text}`));
        } else {
            console.info(styles.success(`+ ${text}`));
        }
    });
};

const listLocalFiles = async (
    folder: 'charts' | 'dashboards',
    root: string,
): Promise<{ slug: string; filePath: string }[]> => {
    const inputDir = path.join(root, folder);
    try {
        const files = await fs.readdir(inputDir);
        return files
            .filter(
                (file) =>
                    file.endsWith('.yml') &&
                    !file.endsWith('.language.map.yml') &&
                    !file.endsWith('.sql.yml'),
            )
            .map((file) => ({
                slug: file.replace(/\.yml$/, ''),
                filePath: path.join(inputDir, file),
            }));
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
            return [];
        }
        throw error;
    }
};

const readLocalContent = async <T>(filePath: string): Promise<T> =>
    yaml.load(await fs.readFile(filePath, 'utf-8')) as T;

const listRemoteCharts = async (projectUuid: string): Promise<string[]> => {
    const slugs: string[] = [];
    let offset = 0;
    let total = 0;
    do {
        const response = await lightdashApi<ApiChartAsCodeListResponse['results']>({
            method: 'GET',
            url: `/api/v1/projects/${projectUuid}/code/charts?offset=${offset}`,
            body: undefined,
        });
        response.charts.forEach((chart) => slugs.push(chart.slug));
        offset = response.offset;
        total = response.total;
    } while (offset < total);
    return slugs;
};

/**
 * Compares the local as-code files with the content of the platform.
 *
 * Exit code is 1 when there is at least one difference so the command can
 * be used as a CI gate.
 */
export const diffHandler = async (options: DiffHandlerOptions): Promise<void> => {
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

    const root = getDiffRoot(options.path);
    const hasFilters =
        options.charts.length > 0 || options.dashboards.length > 0;

    let differences = 0;

    const compareCharts = async (slugs: string[]) => {
        const localFiles = await listLocalFiles('charts', root);
        const localBySlug = new Map(
            localFiles.map((file) => [file.slug, file.filePath]),
        );

        const targets = hasFilters ? slugs : localFiles.map((f) => f.slug);

        for (const slug of targets) {
            const filePath = localBySlug.get(slug);
            if (!filePath) {
                console.info(
                    styles.warning(
                        `\nNo local file for chart "${slug}" (expected ${path.join(
                            'charts',
                            `${slug}.yml`,
                        )})`,
                    ),
                );
                differences += 1;
                // eslint-disable-next-line no-continue
                continue;
            }
            const remote = await getChartAsCodeBySlug(projectId, slug);
            if (!remote) {
                console.info(
                    styles.warning(
                        `\nChart "${slug}" does not exist on the platform`,
                    ),
                );
                differences += 1;
                // eslint-disable-next-line no-continue
                continue;
            }
            const local = await readLocalContent<ChartAsCode>(filePath);
            const lines = computeDiff(
                toYaml(local).split('\n'),
                toYaml(remote).split('\n'),
            );
            const changed = lines.some((line) => line.type !== ' ');
            if (changed) {
                differences += 1;
                printDiff(
                    `Chart "${slug}" (${path.relative(
                        process.cwd(),
                        filePath,
                    )} vs platform)`,
                    lines,
                );
            } else {
                console.info(styles.success(`Chart "${slug}" is up to date`));
            }
        }

        if (!hasFilters) {
            const remoteSlugs = await listRemoteCharts(projectId);
            const missingLocally = remoteSlugs.filter(
                (slug) => !localBySlug.has(slug),
            );
            missingLocally.forEach((slug) => {
                console.info(
                    styles.warning(
                        `\nChart "${slug}" exists on the platform but has no local file`,
                    ),
                );
                differences += 1;
            });
        }
    };

    const compareDashboards = async (slugs: string[]) => {
        const localFiles = await listLocalFiles('dashboards', root);
        const localBySlug = new Map(
            localFiles.map((file) => [file.slug, file.filePath]),
        );

        const targets = hasFilters ? slugs : localFiles.map((f) => f.slug);

        for (const slug of targets) {
            const filePath = localBySlug.get(slug);
            if (!filePath) {
                console.info(
                    styles.warning(
                        `\nNo local file for dashboard "${slug}" (expected ${path.join(
                            'dashboards',
                            `${slug}.yml`,
                        )})`,
                    ),
                );
                differences += 1;
                // eslint-disable-next-line no-continue
                continue;
            }
            const remote = await getDashboardAsCodeBySlug(projectId, slug);
            if (!remote) {
                console.info(
                    styles.warning(
                        `\nDashboard "${slug}" does not exist on the platform`,
                    ),
                );
                differences += 1;
                // eslint-disable-next-line no-continue
                continue;
            }
            const local = await readLocalContent<DashboardAsCode>(filePath);
            const lines = computeDiff(
                toYaml(local).split('\n'),
                toYaml(remote).split('\n'),
            );
            const changed = lines.some((line) => line.type !== ' ');
            if (changed) {
                differences += 1;
                printDiff(
                    `Dashboard "${slug}" (${path.relative(
                        process.cwd(),
                        filePath,
                    )} vs platform)`,
                    lines,
                );
            } else {
                console.info(
                    styles.success(`Dashboard "${slug}" is up to date`),
                );
            }
        }

        if (!hasFilters) {
            const remoteDashboards = await listDashboardAsCode(projectId);
            const missingLocally = remoteDashboards
                .map((dashboard) => dashboard.slug)
                .filter((slug) => !localBySlug.has(slug));
            missingLocally.forEach((slug) => {
                console.info(
                    styles.warning(
                        `\nDashboard "${slug}" exists on the platform but has no local file`,
                    ),
                );
                differences += 1;
            });
        }
    };

    await compareCharts(options.charts);
    await compareDashboards(options.dashboards);

    if (differences > 0) {
        console.info(
            styles.warning(`\n${differences} difference(s) found`),
        );
        process.exitCode = 1;
    } else {
        console.info(styles.success('\nNo differences found'));
    }
};

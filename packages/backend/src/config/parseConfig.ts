import {
    AI_DEFAULT_MAX_QUERY_LIMIT,
    ALL_TASK_NAMES,
    AllowedEmailDomainsRole,
    AllowedEmailDomainsRoles,
    AnyType,
    AuthTokenPrefix,
    cleanColorArray,
    CreateDatabricksCredentials,
    DbtGithubProjectConfig,
    DbtProjectType,
    DbtVersionOption,
    DbtVersionOptionLatest,
    DEFAULT_DEVICE_LOGIN_HINT_DOMAINS,
    getErrorMessage,
    getInvalidHexColors,
    isLightdashMode,
    isOrganizationMemberRole,
    isSchedulerTaskName,
    LightdashMode,
    OrganizationMemberRole,
    ParameterError,
    ParseError,
    SentryConfig,
    SupportedDbtVersions,
    WarehouseTypes,
    WeekDay,
    type SchedulerTaskName,
} from '@lightdash/common';
import * as Sentry from '@sentry/core';
import { type ClientAuthMethod } from 'openid-client';
import { UmamiConfig } from '../analytics/umami/types';
import { VERSION } from '../version';
import {
    aiCopilotConfigSchema,
    AiCopilotConfigSchemaType,
    DEFAULT_ANTHROPIC_MODEL_NAME,
    DEFAULT_DEFAULT_AI_PROVIDER,
    DEFAULT_OPENAI_MODEL_NAME,
    DEFAULT_OPENROUTER_MODEL_NAME,
} from './aiConfigSchema';

enum TokenEnvironmentVariable {
    SERVICE_ACCOUNT = 'LD_SETUP_SERVICE_ACCOUNT_TOKEN',
}

const tokenConfigs = {
    [TokenEnvironmentVariable.SERVICE_ACCOUNT]: {
        prefix: AuthTokenPrefix.SERVICE_ACCOUNT,
    },
};

const isApiValidToken = (tokenVar: TokenEnvironmentVariable) => {
    const { prefix } = tokenConfigs[tokenVar];
    const token = process.env[tokenVar];

    if (!token) return undefined;

    if (token.startsWith(prefix)) {
        return {
            value: token,
        };
    }

    throw new ParseError(
        `Cannot parse API token environment variable ${tokenVar}. The token needs to be prefixed with ${prefix}.`,
        { variant: 'ApiToken' },
    );
};

export const getIntegerFromEnvironmentVariable = (
    name: string,
): number | undefined => {
    const raw = process.env[name];
    if (raw === undefined) {
        return undefined;
    }
    const parsed = Number.parseInt(raw, 10);
    if (Number.isNaN(parsed)) {
        throw new ParseError(
            `Cannot parse environment variable "${name}". Value must be an integer but ${name}=${raw}`,
        );
    }
    return parsed;
};

export const getFloatFromEnvironmentVariable = (
    name: string,
): number | undefined => {
    const raw = process.env[name];
    if (raw === undefined) {
        return undefined;
    }
    const parsed = Number.parseFloat(raw);
    if (Number.isNaN(parsed)) {
        throw new ParseError(
            `Cannot parse environment variable "${name}". Value must be a float but ${name}=${raw}`,
        );
    }
    return parsed;
};

export const getFloatArrayFromEnvironmentVariable = (
    name: string,
): undefined | number[] => {
    const raw = process.env[name];
    if (!raw) {
        return undefined;
    }
    return raw.split(',').map((duration) => {
        const parsed = Number.parseFloat(duration);
        if (Number.isNaN(parsed)) {
            throw new ParseError(
                `Cannot parse environment variable "${name}". All values must be numbers and separated by commas but ${name}=${raw}`,
            );
        }
        return parsed;
    });
};

export const getObjectFromEnvironmentVariable = (
    name: string,
): undefined | object => {
    const raw = process.env[name];
    if (!raw) {
        return undefined;
    }
    try {
        return JSON.parse(raw);
    } catch (e: unknown) {
        throw new ParseError(
            `Cannot parse environment variable "${name}". Value must be valid JSON but ${name}=${raw}. Error: ${getErrorMessage(
                e,
            )}`,
        );
    }
};

const getArrayFromCommaSeparatedList = (envVar: string) => {
    const raw = process.env[envVar];
    if (!raw) {
        return [];
    }

    return raw
        .split(',')
        .map((domain) => domain.trim())
        .filter((domain) => domain.length > 0);
};

export const getHexColorsFromEnvironmentVariable = (
    colorPalette: string | undefined,
): string[] | undefined => {
    if (!colorPalette) {
        return undefined;
    }

    const hexColors = cleanColorArray(colorPalette.split(','));

    // Validate that all colors are valid hex codes
    const invalidColors = getInvalidHexColors(hexColors);

    if (invalidColors.length > 0) {
        throw new ParseError(
            `Cannot parse environment variable "DEFAULT_COLOR_PALETTE_COLORS". All values must be valid hex colors (e.g. #FF0000) but found invalid colors: ${invalidColors.join(
                ', ',
            )}`,
        );
    }

    // Validate that there are exactly 20 colors
    if (hexColors.length !== 20) {
        throw new ParseError(
            `Cannot parse environment variable "DEFAULT_COLOR_PALETTE_COLORS". Must contain exactly 20 colors, but found ${hexColors.length} colors.`,
        );
    }

    return hexColors;
};

/**
 * Given a value, uses the arguments provided to figure out if that value
 * should be decoded as a base64 string.
 *
 * This can be used to circumvent limitations with some secret managers, or to
 * simplify passing some types of values around (e.g file contents)
 */
export const getMaybeBase64EncodedFromEnvironmentVariable = (
    stringContent: string | undefined,
    {
        decodeIfStartsWith,
        decodeUnlessStartsWith,
        stripPrefix = true,
    }: {
        decodeIfStartsWith?: string;
        decodeUnlessStartsWith?: string;
        stripPrefix?: boolean;
    } = {},
) => {
    if (!stringContent) {
        return undefined;
    }

    if (decodeIfStartsWith && decodeUnlessStartsWith) {
        throw new Error(
            'invariant: Cannot use decodeIfstartsWith and decodeUnlessStartsWith in the same check',
        );
    }

    if (
        (decodeIfStartsWith && stringContent.startsWith(decodeIfStartsWith)) ||
        (decodeUnlessStartsWith &&
            !stringContent.startsWith(decodeUnlessStartsWith))
    ) {
        /**
         * If we have a match, figure out if we also want to strip the positive
         * match string from the beginning of the content. This allows us to use
         * things like a `base64:` prefix to tag base64-encoded content, and also
         * strip it from the string to be decoded.
         */
        const contentMaybeWithoutPrefix = stripPrefix
            ? stringContent.substring(decodeIfStartsWith?.length ?? 0)
            : stringContent;

        return Buffer.from(contentMaybeWithoutPrefix, 'base64').toString(
            'utf-8',
        );
    }

    return stringContent;
};

/**
 * Minimal wrapper around getMaybeBase64EncodedFromEnvironmentVariable for PEM-encoded certificates
 * and private keys.
 */
export const getPemFileContent = (certValue: string | undefined) =>
    getMaybeBase64EncodedFromEnvironmentVariable(certValue, {
        /**
         * Use to figure out if we should potentially base64-decode PEM-encoded certificates or not,
         * as part of `private_key_jwt` configuration.
         */
        decodeUnlessStartsWith: '-----BEGIN ', // -----BEGIN CERTIFICATE | -----BEGIN PRIVATE KEY
    });

export type LoggingLevel =
    | 'error'
    | 'warn'
    | 'info'
    | 'http'
    | 'debug'
    | 'audit';
const assertIsLoggingLevel = (x: string): x is LoggingLevel =>
    ['error', 'warn', 'info', 'http', 'debug', 'audit'].includes(x);
const parseLoggingLevel = (raw: string): LoggingLevel => {
    if (!assertIsLoggingLevel(raw)) {
        throw new ParseError(
            `Cannot parse environment variable "LIGHTDASH_LOG_LEVEL". Value must be one of "error", "warn", "info", "debug", "audit" but LIGHTDASH_LOG_LEVEL=${raw}`,
        );
    }
    return raw;
};
type LoggingFormat = 'json' | 'plain' | 'pretty';
const assertIsLoggingFormat = (x: string): x is LoggingFormat =>
    ['json', 'plain', 'pretty'].includes(x);
const parseLoggingFormat = (raw: string): LoggingFormat => {
    if (!assertIsLoggingFormat(raw)) {
        throw new ParseError(
            `Cannot parse environment variable "LIGHTDASH_LOG_FORMAT". Value must be one of "json", "plain", "pretty" but LIGHTDASH_LOG_FORMAT=${raw}`,
        );
    }
    return raw;
};
type LoggingOutput = 'console' | 'file';
const assertIsLoggingOutput = (x: string): x is LoggingOutput =>
    ['console', 'file'].includes(x);
const parseLoggingOutput = (raw: string): LoggingOutput => {
    if (!assertIsLoggingOutput(raw)) {
        throw new ParseError(
            `Cannot parse environment variable "LIGHTDASH_LOG_OUTPUT". Value must be one of "console", "file" but LIGHTDASH_LOG_OUTPUT=${raw}`,
        );
    }
    return raw;
};
export const parseOrganizationMemberRoleArray = (
    envVarName: string,
): OrganizationMemberRole[] | undefined => {
    const raw = process.env[envVarName];
    if (raw === undefined) {
        return undefined;
    }
    return raw.split(',').map((role) => {
        if (!isOrganizationMemberRole(role)) {
            throw new ParseError(
                `Cannot parse environment variable "${envVarName}". Value must be a comma-separated list of OrganizationMemberRole but ${envVarName}=${raw}`,
            );
        }
        return role;
    });
};
/**
 * Semver prerelease: `x.y.z-<id>` (e.g. 2.0.1-test.1, 2.0.1-rc.1).
 * Used by CDN config and (by convention) GA OSS upload skip.
 */
export const isSemverPrereleaseVersion = (
    version: string | undefined,
): boolean =>
    typeof version === 'string' && /^\d+\.\d+\.\d+-.+/.test(version.trim());

/**
 * Parse CDN base URL from environment variable or use default for production.
 * Callers must skip this for prerelease versions (see parseCdnConfig).
 * @returns CDN base URL string if configured, undefined otherwise
 */
const parseCdnBaseUrl = (): string | undefined => {
    const envBaseUrl = process.env.CDN_BASE_URL?.trim();
    if (envBaseUrl) {
        console.log(
            `[CDN Config] Using CDN_BASE_URL from environment variable: ${envBaseUrl}`,
        );
        return envBaseUrl;
    }
    // Default to img0.banmahui.cn in production environment
    if (process.env.NODE_ENV === 'production') {
        const defaultBaseUrl = 'https://img0.banmahui.cn';
        console.log(
            `[CDN Config] CDN_BASE_URL not set, using production default: ${defaultBaseUrl}`,
        );
        return defaultBaseUrl;
    }
    // In development, return undefined to use local static file serving
    console.log(
        '[CDN Config] CDN_BASE_URL not set, using local static file serving (development mode)',
    );
    return undefined;
};

/**
 * Parse static files version from environment variable or fallback to package.json version
 * Priority: STATIC_FILES_VERSION env var > package.json VERSION > undefined
 * @returns Version string if available, undefined otherwise
 */
const parseStaticFilesVersion = (): string | undefined => {
    const envVersion = process.env.STATIC_FILES_VERSION?.trim();
    if (envVersion) {
        console.log(
            `[CDN Config] Using STATIC_FILES_VERSION from environment variable: ${envVersion}`,
        );
        return envVersion;
    }
    // Fallback to package.json version, ensure it's a valid string
    if (VERSION && typeof VERSION === 'string' && VERSION.trim()) {
        const packageVersion = VERSION.trim();
        console.log(
            `[CDN Config] STATIC_FILES_VERSION not set, using package.json version: ${packageVersion}`,
        );
        return packageVersion;
    }
    // If VERSION is invalid, log warning but still return undefined
    // This allows the system to work without version (for backward compatibility)
    console.warn(
        `[CDN Config] STATIC_FILES_VERSION not set and package.json version is invalid: ${VERSION}`,
    );
    return undefined;
};

/**
 * Parse CDN configuration from environment variables
 * @returns CDN configuration object
 */
const parseCdnConfig = (): LightdashConfig['cdn'] => {
    const pathPrefix = process.env.CDN_PATH_PREFIX || 'msy-x';
    const staticFilesVersion = parseStaticFilesVersion();

    // Prerelease tags (2.0.1-test.1) skip OSS upload; force backend-hosted static
    // even if deploy env still injects production CDN_BASE_URL.
    let baseUrl: string | undefined;
    if (isSemverPrereleaseVersion(staticFilesVersion)) {
        console.log(
            `[CDN Config] Prerelease ${staticFilesVersion} �?serving frontend from backend (skip CDN)`,
        );
        baseUrl = undefined;
    } else {
        baseUrl = parseCdnBaseUrl();
    }

    const cdnConfig = {
        baseUrl,
        pathPrefix,
        staticFilesVersion,
    };

    // Log final CDN configuration for debugging
    console.log('[CDN Config] Final CDN configuration:', {
        baseUrl: cdnConfig.baseUrl || '(not set, using local static files)',
        pathPrefix: cdnConfig.pathPrefix,
        staticFilesVersion:
            cdnConfig.staticFilesVersion ||
            '(not set, CDN paths will not include version)',
        fullBaseUrl: baseUrl
            ? `${baseUrl}/${pathPrefix}/static/${staticFilesVersion || ''}`
            : '(not applicable)',
    });

    return cdnConfig;
};

const isEnvValueSet = (name: string): string | undefined => {
    const raw = process.env[name];
    if (raw === undefined) return undefined;
    const trimmed = raw.trim();
    return trimmed === '' ? undefined : trimmed;
};

/** 缺省/非法值回落 300；显式 0 合法（= 关闭去重），负数视为非法 */
const parseUmamiDedupeSeconds = (): number => {
    const raw = isEnvValueSet('UMAMI_COLLECT_DEDUPE_SECONDS');
    if (raw === undefined) {
        return 300;
    }
    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || parsed < 0) {
        return 300;
    }
    return parsed;
};

/** 缺省/非法值回落 1（不采样）；数值 clamp 到 [0, 1] */
const parseUmamiSampleRate = (): number => {
    const raw = isEnvValueSet('UMAMI_COLLECT_SAMPLE_RATE');
    if (raw === undefined) {
        return 1;
    }
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) {
        return 1;
    }
    return Math.min(1, Math.max(0, parsed));
};

/**
 * Umami 埋点配置：endpoint + project + token 三者齐全且
 * UMAMI_COLLECT_ENABLED 为真值（true/1/yes，大小写不敏感）才启用；
 * 否则 enabled=false、零外发。环境变量未注入 / 空串均视为未配置。
 * environment 缺省取 mode（只用于将来的 profile_set，track 事件不写 env）。
 * siteUrl 来自 SITE_URL：后端 track 事件补 `$url`（只给 origin），见 UmamiAnalytics.withSiteUrl。
 */
export const parseUmamiConfig = (
    mode: LightdashMode,
    siteUrl: string,
): UmamiConfig => {
    const endpoint = isEnvValueSet('UMAMI_COLLECT_ENDPOINT');
    const project = isEnvValueSet('UMAMI_COLLECT_PROJECT');
    const token = isEnvValueSet('UMAMI_COLLECT_TOKEN');
    const enabled =
        endpoint !== undefined &&
        project !== undefined &&
        token !== undefined &&
        ['true', '1', 'yes'].includes(
            (isEnvValueSet('UMAMI_COLLECT_ENABLED') ?? '').toLowerCase(),
        );

    return {
        enabled,
        endpoint: endpoint ?? null,
        project: project ?? null,
        token: token ?? null,
        environment: isEnvValueSet('UMAMI_COLLECT_ENVIRONMENT') ?? mode,
        dedupeSeconds: parseUmamiDedupeSeconds(),
        sampleRate: parseUmamiSampleRate(),
        siteUrl,
    };
};

const parseApiExpiration = (envVariable: string): Date | null => {
    const apiExpiration = process.env[envVariable];
    const apiExpirationDays = apiExpiration ? parseInt(apiExpiration, 10) : 30; // Convert to number, this might throw an error
    if (apiExpirationDays === 0) return null; // If 0, we return null, which means, no expiration
    if (Number.isNaN(apiExpirationDays)) {
        throw new ParameterError(`${envVariable} must be a valid number`);
    }
    return new Date(Date.now() + 1000 * 60 * 60 * 24 * apiExpirationDays);
};

const parseEnum = <T>(
    value: string | undefined,
    enumObj?: AnyType,
): T | undefined => {
    if (!value) return undefined;

    const enumValues = enumObj ? Object.values(enumObj) : [];
    if (enumValues.length > 0 && !enumValues.includes(value)) {
        throw new ParameterError(
            `Invalid value "${value}". Must be one of ${enumValues.join(', ')}`,
        );
    }
    return value as T;
};

const getInitialSetupConfig = (): LightdashConfig['initialSetup'] => {
    const parseCompute = (): CreateDatabricksCredentials['compute'] => {
        // This is a stringified array of objects, in JSON format
        // If format is not correct, it will throw an error
        const compute = process.env.LD_SETUP_PROJECT_COMPUTE;
        if (!compute) return undefined;
        return JSON.parse(compute) as CreateDatabricksCredentials['compute'];
    };

    try {
        if (!process.env.LD_SETUP_ADMIN_EMAIL) return undefined;

        const projectPat = process.env.LD_SETUP_PROJECT_PAT;
        if (!projectPat) {
            throw new ParameterError(
                `LD_SETUP_PROJECT_PAT is required for initial setup`,
                { variant: 'ApiToken' },
            );
        }

        return {
            organization: {
                admin: {
                    name: process.env.LD_SETUP_ADMIN_NAME || 'Admin User',
                    email: process.env.LD_SETUP_ADMIN_EMAIL!,
                },
                emailDomains: getArrayFromCommaSeparatedList(
                    'LD_SETUP_ORGANIZATION_EMAIL_DOMAIN',
                ),
                defaultRole:
                    parseEnum<AllowedEmailDomainsRole>(
                        process.env.LD_SETUP_ORGANIZATION_DEFAULT_ROLE,
                        AllowedEmailDomainsRoles,
                    ) || OrganizationMemberRole.VIEWER,
                name: process.env.LD_SETUP_ORGANIZATION_NAME!,
            },
            // TODO: Does this need validation as well?
            apiKey: process.env.LD_SETUP_ADMIN_API_KEY
                ? {
                      token: process.env.LD_SETUP_ADMIN_API_KEY,
                      expirationTime: parseApiExpiration(
                          'LD_SETUP_API_KEY_EXPIRATION',
                      ),
                  }
                : undefined,
            serviceAccount: isApiValidToken(
                TokenEnvironmentVariable.SERVICE_ACCOUNT,
            )
                ? {
                      token: process.env.LD_SETUP_SERVICE_ACCOUNT_TOKEN!,
                      expirationTime: parseApiExpiration(
                          'LD_SETUP_SERVICE_ACCOUNT_EXPIRATION',
                      ),
                  }
                : undefined,
            project: {
                name: process.env.LD_SETUP_PROJECT_NAME!,
                type: WarehouseTypes.DATABRICKS,
                catalog: process.env.LD_SETUP_PROJECT_CATALOG,
                database: process.env.LD_SETUP_PROJECT_SCHEMA!,
                serverHostName: process.env.LD_SETUP_PROJECT_HOST!,
                httpPath: process.env.LD_SETUP_PROJECT_HTTP_PATH!,
                personalAccessToken: projectPat,
                requireUserCredentials: undefined,
                startOfWeek: parseEnum<WeekDay>(
                    process.env.LD_SETUP_START_OF_WEEK,
                    WeekDay,
                ),
                compute: parseCompute(),
                dbtVersion:
                    parseEnum<SupportedDbtVersions>(
                        process.env.LD_SETUP_DBT_VERSION,
                        SupportedDbtVersions,
                    ) || DbtVersionOptionLatest.LATEST,
            },
            dbt: {
                type: DbtProjectType.GITHUB,
                authorization_method: 'personal_access_token',
                personal_access_token: process.env.LD_SETUP_GITHUB_PAT!,
                repository: process.env.LD_SETUP_GITHUB_REPOSITORY!,
                branch: process.env.LD_SETUP_GITHUB_BRANCH!,
                project_sub_path: process.env.LD_SETUP_GITHUB_PATH || '/',
                host_domain: undefined,
            },
        };
    } catch (e) {
        // If a variable is not set, we will skip the initial setup
        // log an error, but don't throw an error, to avoid blocking the backend.
        //
        // Unless it's related to API tokens, in which case we throw an error to get
        // a proper token. Otherwise, the CLI will not work and the app will be in a state
        // that needs to be recovered.
        if (
            (e instanceof ParseError && e.data.variant === 'ApiToken') ||
            (e instanceof ParameterError && e.data.variant === 'ApiToken')
        ) {
            throw e;
        }

        console.error('Error parsing initial setup config', e);
        return undefined;
    }
};

/**
 * This method is some kind of subset of the initial setup config
 * and it is used to update some of the values on server restart
 */
export const getUpdateSetupConfig = (): LightdashConfig['updateSetup'] => {
    if (
        process.env.LD_SETUP_ADMIN_API_KEY &&
        !process.env.LD_SETUP_ADMIN_EMAIL
    ) {
        throw new ParameterError(
            `LD_SETUP_ADMIN_API_KEY is present, but there is no LD_SETUP_ADMIN_EMAIL to create a PAT for`,
        );
    }

    return {
        organization: {
            admin: {
                email: process.env.LD_SETUP_ADMIN_EMAIL,
            },
            emailDomains: getArrayFromCommaSeparatedList(
                'LD_SETUP_ORGANIZATION_EMAIL_DOMAIN',
            ),
            defaultRole: parseEnum<AllowedEmailDomainsRole>(
                process.env.LD_SETUP_ORGANIZATION_DEFAULT_ROLE,
                AllowedEmailDomainsRoles,
            ),
        },
        apiKey: {
            token: process.env.LD_SETUP_ADMIN_API_KEY,
            expirationTime: parseApiExpiration('LD_SETUP_API_KEY_EXPIRATION'),
        },
        project: {
            httpPath: process.env.LD_SETUP_PROJECT_HTTP_PATH,
            dbtVersion: parseEnum<SupportedDbtVersions>(
                process.env.LD_SETUP_DBT_VERSION,
                SupportedDbtVersions,
            ),
            personalAccessToken: process.env.LD_SETUP_PROJECT_PAT,
        },
        serviceAccount: isApiValidToken(
            TokenEnvironmentVariable.SERVICE_ACCOUNT,
        )
            ? {
                  token: process.env.LD_SETUP_SERVICE_ACCOUNT_TOKEN!,
                  expirationTime: parseApiExpiration(
                      'LD_SETUP_SERVICE_ACCOUNT_EXPIRATION',
                  ),
              }
            : undefined,
        dbt: {
            personal_access_token: process.env.LD_SETUP_GITHUB_PAT,
        },
        embed: {
            allowAllDashboards:
                process.env.LD_SETUP_EMBED_ALLOW_ALL_DASHBOARDS === 'true',
            secret: process.env.LD_SETUP_EMBED_SECRET,
        },
    };
};

export const parseBaseS3Config = (): LightdashConfig['s3'] => {
    const endpoint = process.env.S3_ENDPOINT;
    const publicEndpoint = process.env.S3_PUBLIC_ENDPOINT || undefined;
    const bucket = process.env.S3_BUCKET;
    const region = process.env.S3_REGION;
    const accessKey = process.env.S3_ACCESS_KEY;
    const secretKey = process.env.S3_SECRET_KEY;
    const forcePathStyle = process.env.S3_FORCE_PATH_STYLE === 'true';
    const expirationTime = parseInt(
        process.env.S3_EXPIRATION_TIME || '259200', // 3 days in seconds
        10,
    );
    const pathPrefix = process.env.S3_PATH_PREFIX;

    if (!endpoint || !bucket || !region) {
        return undefined;
    }

    return {
        endpoint,
        publicEndpoint,
        bucket,
        region,
        accessKey,
        secretKey,
        expirationTime,
        forcePathStyle,
        pathPrefix,
    };
};

export const parseResultsS3Config = (): LightdashConfig['results']['s3'] => {
    const baseS3Config = parseBaseS3Config();

    if (!baseS3Config) {
        return undefined;
    }

    const {
        endpoint: baseEndpoint,
        publicEndpoint: basePublicEndpoint,
        bucket: baseBucket,
        region: baseRegion,
        accessKey: baseAccessKey,
        secretKey: baseSecretKey,
        forcePathStyle: baseForcePathStyle,
        pathPrefix: basePathPrefix,
    } = baseS3Config;

    const bucket =
        process.env.RESULTS_S3_BUCKET ||
        process.env.RESULTS_CACHE_S3_BUCKET || // Deprecated
        baseBucket;
    const region =
        process.env.RESULTS_S3_REGION ||
        process.env.RESULTS_CACHE_S3_REGION || // Deprecated
        baseRegion;
    const accessKey =
        process.env.RESULTS_S3_ACCESS_KEY ||
        process.env.RESULTS_CACHE_S3_ACCESS_KEY || // Deprecated
        baseAccessKey;
    const secretKey =
        process.env.RESULTS_S3_SECRET_KEY ||
        process.env.RESULTS_CACHE_S3_SECRET_KEY || // Deprecated
        baseSecretKey;

    return {
        endpoint: baseEndpoint, // ! For now we keep reusing the S3_ENDPOINT like we have been so far, we are just going to enforce it
        publicEndpoint: basePublicEndpoint,
        forcePathStyle: baseForcePathStyle, // ! For now we keep reusing the S3_FORCE_PATH_STYLE like we have been so far, we are just going to enforce it
        pathPrefix: basePathPrefix,
        bucket,
        region,
        accessKey,
        secretKey,
    };
};

const validateTaskList = (tasks: string[], envVarName: string) => {
    const validTasks: SchedulerTaskName[] = [];
    const invalidTasks: string[] = [];

    for (const task of tasks) {
        if (isSchedulerTaskName(task)) {
            validTasks.push(task as SchedulerTaskName);
        } else {
            invalidTasks.push(task);
        }
    }

    if (invalidTasks.length > 0) {
        console.warn(
            `Invalid scheduler tasks found in ${envVarName} environment variable: ${invalidTasks.join(
                ', ',
            )}. These tasks will be ignored.`,
        );
    }

    return validTasks;
};

const parseAndSanitizeSchedulerTasks = (): Array<SchedulerTaskName> => {
    const includeTasks = getArrayFromCommaSeparatedList(
        'SCHEDULER_INCLUDE_TASKS',
    );
    const excludeTasks = getArrayFromCommaSeparatedList(
        'SCHEDULER_EXCLUDE_TASKS',
    );

    // If neither is set, return undefined (run all tasks)
    if (includeTasks.length === 0 && excludeTasks.length === 0) {
        return ALL_TASK_NAMES;
    }

    if (includeTasks.length > 0 && excludeTasks.length > 0) {
        throw new ParseError(
            `Cannot set both SCHEDULER_INCLUDE_TASKS and SCHEDULER_EXCLUDE_TASKS environment variables. Please use only one of them.`,
        );
    }

    // Validate include tasks
    const validIncludeTasks = validateTaskList(
        includeTasks,
        'SCHEDULER_INCLUDE_TASKS',
    );

    // Validate exclude tasks
    const validExcludeTasks = validateTaskList(
        excludeTasks,
        'SCHEDULER_EXCLUDE_TASKS',
    );

    // Handle different scenarios
    if (validIncludeTasks.length > 0 && validExcludeTasks.length === 0) {
        return validIncludeTasks;
    }

    if (validIncludeTasks.length === 0 && validExcludeTasks.length > 0) {
        // Only exclude set: include all and exclude the ones from the variable
        return ALL_TASK_NAMES.filter(
            (task) => !validExcludeTasks.includes(task),
        );
    }

    return ALL_TASK_NAMES;
};

export type LoggingConfig = {
    level: LoggingLevel;
    format: LoggingFormat;
    outputs: LoggingOutput[];
    consoleFormat: LoggingFormat | undefined;
    consoleLevel: LoggingLevel | undefined;
    fileFormat: LoggingFormat | undefined;
    fileLevel: LoggingLevel | undefined;
    filePath: string;
};

export type LightdashSecrets = {
    active: string;
    fallbacks: readonly string[];
    all: readonly string[];
};

export type LightdashConfig = {
    lightdashSecret: string;
    /** Always equals lightdashSecrets.active; kept for compatibility */
    lightdashSecrets: LightdashSecrets;
    secureCookies: boolean;
    cookieSameSite?: 'lax' | 'none';
    security: {
        contentSecurityPolicy: {
            reportOnly: boolean;
            allowedDomains: string[];
            reportUri?: string;
            frameAncestors: string[];
        };
        crossOriginResourceSharingPolicy: {
            enabled: boolean;
            allowedDomains: string[];
        };
    };
    cookiesMaxAgeHours?: number;
    trustProxy: boolean;
    databaseConnectionUri?: string;
    smtp: SmtpConfig | undefined;
    rudder: RudderConfig;
    posthog: PosthogConfig | undefined;
    umami: UmamiConfig;
    mode: LightdashMode;
    license: {
        licenseKey: string | null;
    };
    sentry: SentryConfig;
    auth: AuthConfig;
    intercom: IntercomConfig;
    pylon: PylonConfig;
    siteUrl: string;
    staticIp: string;
    lightdashCloudInstance: string | undefined;
    k8s: {
        nodeName: string | undefined;
        podName: string | undefined;
        podNamespace: string | undefined;
    };
    prometheus: {
        enabled: boolean;
        port: string | number;
        path: string;
        prefix?: string;
        gcDurationBuckets?: number[];
        eventLoopMonitoringPrecision?: number;
        labels?: Object;
    };
    database: {
        connectionUri: string | undefined;
        maxConnections: number | undefined;
        minConnections: number | undefined;
    };
    allowMultiOrgs: boolean;
    maxPayloadSize: string;
    query: {
        maxLimit: number;
        defaultLimit: number;
        csvCellsLimit: number;
        timezone: string | undefined;
        maxPageSize: number;
        useSqlPivotResults: boolean;
        /**
         * Hard cap on rows written to a non-pivot CSV export, guards against a runaway
         * "all results" export exhausting memory/disk on the API pod. When hit the export
         * is marked as truncated so the UI can warn the user.
         */
        exportMaxRows: number;
        /**
         * Memory budget (in cells) for pivot exports, which materialise the whole
         * result in memory (rows array + formatted string matrix). It tightens
         * `csvCellsLimit` so a huge pivot export is truncated instead of OOMKilling
         * the pod. See `utils/FileDownloadUtils/exportLimits.ts`.
         */
        exportMaxPivotCells: number;
        /**
         * 看板一键导出（CSV/XLSX）的累计行数上限：一次导出所有图写入的总行数
         * 超过它就直接失败并提示缩小范围，避免几十张图 × 1M 行把 /tmp、
         * S3 体积和任务时长同时打爆。
         */
        dashboardExportMaxTotalRows: number;
    };
    pivotTable: {
        maxColumnLimit: number;
    };
    chart: {
        versionHistory: {
            daysLimit: number;
        };
    };
    // This is the override color palette for the organization
    appearance: {
        overrideColorPalette?: string[];
        overrideColorPaletteName?: string;
    };
    s3?: S3Config;
    cdn?: {
        baseUrl?: string;
        pathPrefix: string;
        staticFilesVersion?: string;
    };
    headlessBrowser: HeadlessBrowserConfig;
    results: {
        cacheEnabled: boolean;
        autocompleteEnabled: boolean;
        cacheStateTimeSeconds: number;
        /** gzip-compress result JSONL files in S3 (readers auto-detect) */
        jsonlGzip: boolean;
        s3?: Omit<S3Config, 'expirationTime'>;
    };
    slack?: SlackConfig;
    scheduler: {
        enabled: boolean;
        concurrency: number;
        jobTimeout: number;
        /**
         * 看板导出任务（EXPORT_CONTENT / EXPORT_CSV_DASHBOARD）单独的超时：
         * 一张大看板要在每个 Tab 里合并多个 xlsx，10 分钟的默认值不够。
         * 注意超时只中止等待、不中止后台执行（见 docs/ops）。
         */
        exportJobTimeout: number;
        screenshotTimeout?: number;
        tasks: Array<SchedulerTaskName>;
        queryHistory: {
            cleanup: {
                enabled: boolean;
                retentionDays: number;
                batchSize: number;
                delayMs: number;
                maxBatches?: number;
                schedule: string;
            };
        };
    };
    groups: {
        enabled: boolean;
    };
    extendedUsageAnalytics: {
        enabled: boolean;
    };
    logging: LoggingConfig;
    ai: {
        copilot: AiCopilotConfigSchemaType;
        analyticsProjectUuid?: string;
        analyticsDashboardUuid?: string;
    };
    embedding: {
        enabled: boolean;
        events?: {
            enabled: boolean;
            rateLimiting: {
                maxEventsPerWindow: number;
                windowDurationMs: number;
            };
            allowedOrigins: string[];
            enablePostMessage: boolean;
        };
    };
    scim: {
        enabled: boolean;
    };
    serviceAccount: {
        enabled: boolean;
    };
    github: {
        appName: string;
        redirectDomain: string;
    };
    gitlab: {
        clientId: string | undefined;
        clientSecret: string | undefined;
        redirectDomain: string;
    };
    contentAsCode: {
        maxDownloads: number;
    };
    microsoftTeams: {
        enabled: boolean;
    };
    googleCloudPlatform: {
        projectId?: string;
    };

    initialSetup?: {
        organization: {
            admin: {
                email: string;
                name: string;
            };
            emailDomains: string[];
            name: string;
            defaultRole: AllowedEmailDomainsRole;
        };
        apiKey?: {
            token: string;
            expirationTime: Date | null;
        };
        serviceAccount?: {
            token: string;
            expirationTime: Date | null;
        };
        project: CreateDatabricksCredentials & {
            name: string;
            dbtVersion: DbtVersionOption;
        };
        dbt: DbtGithubProjectConfig;
    };
    updateSetup?: {
        organization?: {
            admin: {
                email?: string;
            };
            emailDomains: string[];
            defaultRole?: AllowedEmailDomainsRole;
        };
        apiKey: {
            token?: string;
            expirationTime: Date | null;
        };
        dbt: {
            personal_access_token?: string;
        };
        project: {
            httpPath?: CreateDatabricksCredentials['httpPath'];
            dbtVersion?: DbtVersionOption;
            personalAccessToken?: CreateDatabricksCredentials['personalAccessToken'];
        };
        serviceAccount?: {
            token: string;
            expirationTime: Date | null;
        };
        embed?: {
            allowAllDashboards?: boolean;
            secret?: string;
        };
    };
    mcp: {
        enabled: boolean;
        /**
         * OAuth scopes required to access the MCP server.
         * Scopes are advertised to MCP clients through the protected resource
         * metadata endpoint (RFC9728).
         */
        oauthRequiredScopes: string[];
        /**
         * Deployment-level default project UUID (from LIGHTDASH_PROJECT_UUID).
         * Used as the last fallback when resolving a project for MCP tools
         * (after explicit argument, user-level default and organization-level
         * default). Not set by default - it must be configured explicitly by
         * the deployment; in multi-tenant deployments leave it unset and rely
         * on per-level permission checks for safety.
         */
        defaultProjectUuid: string | null;
        /**
         * 强制看板模式（MCP_DASHBOARD_STRICT，对齐 v1 独立包同名义）：
         * 查数工具必须先解析出关联看板（dashboardUuid），否则阻断并返回
         * 配置/权限/选择类结构化文案。默认 false（内部分析师不受影响）。
         */
        dashboardStrict: boolean;
        /** 无看板权限时给客户的联系文案（MCP_DASHBOARD_CONTACT） */
        dashboardContact: string;
    };
    customRoles: {
        enabled: boolean;
    };
    analyticsEmbedSecret?: string;
    experimentalExplorerImprovements: boolean;
    adminApi?: {
        host?: string;
        apiKey?: string;
    };
    adminNest: {
        baseUrl: string;
        timeoutMs: number;
    };
    appRuntime: AppRuntimeConfig;
    softDelete: {
        enabled: boolean;
        retentionDays: number;
    };
};

export type AppRuntimeConfig = {
    enabled: boolean;
    /** Coding agent invoked by the data-app generation pipeline. */
    dataAppCodingAgent: 'claude' | 'codex';
    lightdashOrigin: string;
    cdnOrigin: string | null;
    /**
     * Origin where data-app preview iframes are served, distinct from the
     * Lightdash app origin (e.g., `https://acme.lightdash.app`). When null,
     * previews are served same-origin �?dev / pre-cutover behavior. The
     * host filter rejects requests on this hostname unless the path matches
     * the preview-router prefix.
     */
    previewOrigin: string | null;
    /**
     * Additional origins allowed in the preview iframe CSP for style-src
     * and font-src directives. Parsed from a comma-separated env var
     * (e.g. `https://fonts.googleapis.com,https://fonts.gstatic.com`).
     */
    cspAllowedOrigins: string[];
    s3: S3Config | null;
    e2bApiKey: string | null;
    e2bTemplateName: string;
    /**
     * Tag identifying which build of `e2bTemplateName` to launch sandboxes
     * from. Composed into `name:tag` for `Sandbox.create`. Empty string falls
     * back to E2B's implicit `default` tag �?used as a transition state for
     * deployments that haven't picked up a version-tagged build yet.
     */
    e2bTemplateTag: string;
    /**
     * Separate template name+tag for the AI writeback sandbox. Decoupled from
     * the data-app template so operators can pin or roll back the writeback
     * image independently (e.g. roll back writeback without disturbing data
     * apps). Defaults match the release workflow's build target.
     */
    e2bAiWritebackTemplateName: string;
    e2bAiWritebackTemplateTag: string;
    /**
     * Which sandbox backend the data-app pipeline launches sandboxes on.
     * `e2b` keeps today's hosted path; `docker` runs a plain local container
     * (dev / self-host testbed �?see docs/sandbox-runtime.md);
     * `lambda-microvm` runs AWS Lambda MicroVMs (native suspend/resume);
     * `azure-sandboxes` runs Azure Container Apps Sandboxes (native
     * suspend/resume �?the Azure analog of E2B / Lambda MicroVMs);
     * `gcp-cloud-run` runs Google Cloud Run Sandboxes behind a gateway service
     * deployed with `--sandbox-launcher` (object-store snapshots, like Docker).
     * Later: kubernetes | ecs | microsandbox.
     */
    sandboxProvider:
        | 'e2b'
        | 'docker'
        | 'lambda-microvm'
        | 'azure-sandboxes'
        | 'gcp-cloud-run';
    /**
     * OCI image the `docker` sandbox provider launches data-app containers
     * from. Built locally from sandboxes/data-apps (e.g. `lightdash-sandbox:local`).
     */
    sandboxDockerImage: string;
    /**
     * OCI image the `docker` sandbox provider launches AI writeback containers
     * from. Decoupled from the data-app image (different toolchain: dbt venvs +
     * Lightdash CLI + Claude Code) �?the Docker analog of the separate E2B
     * writeback template. Built locally from sandboxes/ai-writeback (e.g.
     * `lightdash-ai-writeback:local`).
     */
    sandboxAiWritebackDockerImage: string;
    /** OCI image used by managed project onboarding with the Docker provider. */
    sandboxAgentOnboardingDockerImage: string;
    /**
     * How long a *running* sandbox can be idle before the backend suspends it.
     * Feeds the native-pause provider's own idle policy (Lambda MicroVMs'
     * AWS-side auto-suspend); ignored by E2B (which has its own timeout) and
     * Docker. Defaults to 30 minutes.
     */
    sandboxIdleTimeoutMs: number;
    /**
     * How long a *suspended* sandbox snapshot is kept (resumable) before it is
     * reclaimed. Feeds the native-pause provider's idle policy (Lambda MicroVMs'
     * AWS-side auto-terminate). Defaults to 7 days.
     */
    sandboxSnapshotRetentionMs: number;
    /**
     * Static config the `lambda-microvm` sandbox provider needs (region, IAM
     * execution role, network connectors, idle policy). Idle/suspended durations
     * are derived from `sandboxIdleTimeoutMs`/`sandboxSnapshotRetentionMs` so the
     * AWS-side `idlePolicy` (auto-suspend / auto-terminate) governs idle expiry.
     * Always populated (with defaults); only read when the provider is
     * `lambda-microvm`.
     */
    lambdaMicroVm: {
        region: string;
        executionRoleArn: string | null;
        ingressConnectorArn: string;
        egressConnectorArn: string;
        maxIdleDurationSeconds: number;
        suspendedDurationSeconds: number;
    };
    /**
     * Lambda MicroVM image ARN the data-app pipeline runs from (the
     * `lambda-microvm` analog of the Docker data-app image).
     * Built out-of-band by the image pipeline (see sandboxes/). Required only
     * when `sandboxProvider === 'lambda-microvm'`.
     */
    lambdaMicroVmDataAppImageArn: string | null;
    /**
     * Lambda MicroVM image ARN the AI writeback pipeline runs from (decoupled
     * from the data-app image, mirroring the split Docker images).
     * Required only when `sandboxProvider === 'lambda-microvm'`.
     */
    lambdaMicroVmAiWritebackImageArn: string | null;
    /**
     * Shared config for the `azure-sandboxes` provider (subscription / resource
     * group / region + ADC data-plane API version, Entra token scope, and sandbox
     * resource tier). The per-feature sandbox group + disk image are separate
     * fields below. Always populated (with defaults); `subscriptionId`/`resourceGroup`
     * are only required when the provider is `azure-sandboxes`.
     */
    azureSandboxes: {
        subscriptionId: string | null;
        resourceGroup: string | null;
        region: string;
        apiVersion: string;
        tokenScope: string;
        resourceTier: string;
    };
    /**
     * Sandbox group the data-app pipeline runs sandboxes in (one group + disk
     * image per feature, mirroring the split Docker images / Lambda ARNs).
     * Required only when `sandboxProvider === 'azure-sandboxes'`.
     */
    azureSandboxesDataAppGroup: string | null;
    /** Disk image **id** (UUID assigned at registration) the data-app pipeline
     * launches from �?passed as `sourcesRef.diskImage.id`. Required only when
     * `azure-sandboxes`. */
    azureSandboxesDataAppDiskImage: string | null;
    /**
     * Sandbox group the AI writeback pipeline runs sandboxes in (decoupled from
     * the data-app group). Required only when `sandboxProvider === 'azure-sandboxes'`.
     */
    azureSandboxesAiWritebackGroup: string | null;
    /** Disk image the AI writeback pipeline launches (decoupled from the data-app
     * image). Required only when `azure-sandboxes`. */
    azureSandboxesAiWritebackDiskImage: string | null;
    /**
     * Config for the `gcp-cloud-run` provider: URL + shared secret of the
     * sandbox gateway Cloud Run service (deployed with `--sandbox-launcher`,
     * data-app toolchain image baked in). Required only when
     * `sandboxProvider === 'gcp-cloud-run'`.
     */
    gcpCloudRun: {
        sandboxUrl: string | null;
        sandboxSecret: string | null;
    };
    /** E2B template used by managed project onboarding. */
    e2bAgentOnboardingTemplateName: string;
    e2bAgentOnboardingTemplateTag: string;
    /**
     * Lean template name+tag for the general-purpose coding agent (`editRepo`):
     * git + Claude CLI + the generic skill only �?no dbt venvs, no compile
     * wrapper, no profiles. Defaults to the `lightdash-ai-coding-agent` image at
     * the running version's tag, published per release by the post-release
     * workflow; override the name/tag to pin, roll back, or point at another
     * image for local dev.
     */
    e2bCodingAgentTemplateName: string;
    e2bCodingAgentTemplateTag: string;
    /**
     * Claude Code OpenTelemetry tracing for data-app builds. When enabled, the
     * `claude` CLI in the sandbox exports OTLP traces (a span per LLM request /
     * tool call) to `endpoint`, nested under the backend's `DataApp.generate`
     * parent span. The endpoint/protocol/interval are generic OTLP settings;
     * `auth` selects how export headers are minted (see `gcpOtelAuth.ts`).
     */
    otel: DataAppOtelConfig;
    /**
     * NPM registry hosts added to the sandbox egress allowlist when a version
     * has a custom dependency set (`app_versions.dependencies` non-null).
     * Template-only builds never gain these hosts. Comma-separated env var
     * `LIGHTDASH_APP_DEPENDENCY_REGISTRY_HOSTS`; defaults to the public npm
     * registry.
     */
    dependencyRegistryHosts: string[];
    /**
     * Timeout in milliseconds for the `pnpm install` step that runs before the
     * Vite build when a version has custom dependencies. Defaults to 2 minutes.
     */
    dependencyInstallTimeoutMs: number;
    /**
     * Minimum age (in days) a declared custom dependency's resolved version
     * must have since publication, checked against npm registry metadata at
     * upload time. Guards against freshly-published (potentially compromised)
     * versions. Env var `LIGHTDASH_APP_DEPENDENCY_MIN_RELEASE_AGE_DAYS`.
     *
     * `0` (default) disables the check �?deliberately off, matching the rest
     * of the custom-dependencies feature, since enabling it adds registry
     * round-trips and can block legitimate recent releases. When you do turn
     * it on, `3` is a sensible starting point: it mirrors this repo's own
     * `minimum-release-age=3d` npm policy.
     */
    dependencyMinReleaseAgeDays: number;
    /**
     * When true, every resolved package in a custom-dependency upload's
     * lockfile (direct + transitive) is checked against the OSV
     * malicious-packages feed at upload time; known-malicious versions are
     * rejected. Only runs for uploads that already passed the custom-deps
     * gates, so orgs not using custom deps are unaffected.
     *
     * Env var `LIGHTDASH_APP_DEPENDENCY_MALWARE_CHECK_ENABLED`; defaults to
     * `true`. It is precise (matches only OSV `MAL-` advisories, so
     * near-zero false positives), which is why it is the one dependency guard
     * that defaults on. The check FAILS CLOSED �?if OSV can't be reached the
     * upload is rejected �?so an instance whose backend has no egress to
     * `api.osv.dev` (air-gapped, or during an OSV outage) must set this to
     * `false` to keep uploading custom-dependency apps.
     */
    dependencyMalwareCheckEnabled: boolean;
    /**
     * When false, app generation never runs chart sample queries, so no
     * warehouse row values are sent to the sandbox or the LLM �?the per-chart
     * "include sample data" opt-in is disabled instance-wide and hidden in
     * the UI. Env var `LIGHTDASH_APP_SAMPLE_DATA_ENABLED`; defaults to `true`.
     */
    sampleDataEnabled: boolean;
};

export type DataAppOtelConfig = {
    enabled: boolean;
    /** OTLP collector endpoint the sandbox exports traces to. */
    endpoint: string;
    /** OTEL_EXPORTER_OTLP_PROTOCOL value (e.g. `http/protobuf`, `grpc`). */
    protocol: string;
    /** OTEL_TRACES_EXPORT_INTERVAL (ms) �?short so spans flush before teardown. */
    exportIntervalMs: number;
    /**
     * How OTLP export auth headers are resolved per build. `none` exports with
     * no auth headers; `gcp` mints a fresh bearer token at execute time. Keep
     * provider-specific behaviour out of this config �?it only selects a path.
     */
    auth: DataAppOtelAuthConfig;
};

export type DataAppOtelAuthConfig =
    | { type: 'none' }
    | { type: 'gcp'; quotaProjectId: string | null };

export type SlackConfig = {
    signingSecret?: string;
    clientId?: string;
    clientSecret?: string;
    stateSecret: string;
    appToken?: string;
    port: number;
    socketMode?: boolean;
    channelsCachedTime: number;
    supportUrl: string;
};
export type HeadlessBrowserConfig = {
    host?: string;
    port?: string;
    internalLightdashHost: string;
    browserEndpoint: string;
};
export type S3Config = {
    region: string;
    endpoint: string;
    /** Optional public/CDN endpoint for browser-facing asset URLs */
    publicEndpoint?: string;
    bucket: string;
    expirationTime?: number;
    accessKey?: string;
    secretKey?: string;
    forcePathStyle?: boolean;
    pathPrefix?: string;
    /** Ordered credential sources for AWS SDK resolution */
    useCredentialsFrom?: string[];
};
export type IntercomConfig = {
    appId: string;
    apiBase: string;
};

type PylonConfig = {
    appId: string;
    identityVerificationSecret?: string;
};

export type RudderConfig = {
    writeKey: string | undefined;
    dataPlaneUrl: string | undefined;
};

export type PosthogConfig = {
    projectApiKey: string;
    feApiHost: string;
    beApiHost: string;
};

type JwtKeySetConfig = {
    /**
     * Path or content of the x509 pem-encoded public key certificate for use as part of
     * private_key_jwt token auth,
     */
    x509PublicKeyCertPath: string | undefined;
    x509PublicKeyCert: string | undefined;

    /**
     * Path or content of the private key file used as part of private_key_jwt. Must be a
     * valid key for x509PublicKeyCert[Path] defined above.
     */
    privateKeyFilePath: string | undefined;
    privateKeyFile: string | undefined;
};

export type AuthAzureADConfig = {
    oauth2ClientId: string | undefined;
    oauth2ClientSecret: string | undefined;
    oauth2TenantId: string | undefined;
    loginPath: string;
    callbackPath: string;

    /**
     * OpenID Connect metadata endpoint, available under the Azure application's
     * Endpoints section.
     *
     * Inferred from the tenantID, if not specified (and the tenantID is available)
     */
    openIdConnectMetadataEndpoint: string | undefined;
} & JwtKeySetConfig;

export type AuthGoogleConfig = {
    oauth2ClientId: string | undefined;
    oauth2ClientSecret: string | undefined;
    loginPath: string;
    callbackPath: string;
    googleDriveApiKey: string | undefined;
    enabled: boolean;
    enableGCloudADC: boolean;
};

type AuthOktaConfig = {
    oauth2Issuer: string | undefined;
    oauth2ClientId: string | undefined;
    oauth2ClientSecret: string | undefined;
    authorizationServerId: string | undefined;
    extraScopes: string | undefined;
    oktaDomain: string | undefined;
    callbackPath: string;
    loginPath: string;
};

type AuthOneLoginConfig = {
    oauth2Issuer: string | undefined;
    oauth2ClientId: string | undefined;
    oauth2ClientSecret: string | undefined;
    callbackPath: string;
    loginPath: string;
};

type AuthOidcConfig = {
    callbackPath: string;
    loginPath: string;
    clientId: string | undefined;
    clientSecret: string | undefined;
    clientForceRedirect: boolean;
    metadataDocumentEndpoint: string | undefined;
    authSigningAlg: string | undefined;
    authMethod: ClientAuthMethod | undefined;
    scopes: string | undefined;
} & JwtKeySetConfig;

type AuthSnowflakeConfig = {
    clientId: string | undefined;
    clientSecret: string | undefined;
    authorizationEndpoint: string | undefined;
    tokenEndpoint: string | undefined;
    callbackPath: string;
    loginPath: string;
};

export type AuthConfig = {
    disablePasswordAuthentication: boolean;
    /** 设备码确认页登录提示的自建 SSO 域名映射，默认覆盖已知站点，可用环境变量覆盖 */
    deviceLoginHintDomains: {
        wechat: string[];
        dingtalk: string[];
    };
    /**
     * @deprecated Group Sync is deprecated. https://github.com/lightdash/lightdash/issues/12430
     */
    enableGroupSync: boolean;
    enableOidcLinking: boolean;
    enableOidcToEmailLinking: boolean;
    google: AuthGoogleConfig;
    okta: AuthOktaConfig;
    oneLogin: AuthOneLoginConfig;
    azuread: AuthAzureADConfig;
    oidc: AuthOidcConfig;
    snowflake: AuthSnowflakeConfig;
    pat: {
        enabled: boolean;
        allowedOrgRoles: OrganizationMemberRole[];
        maxExpirationTimeInDays: number | undefined;
    };
    oauthServer?: {
        accessTokenLifetime: number; // in seconds (default = 1 hour)
        refreshTokenLifetime: number; // in seconds (default = 2 weeks)
    };
};

export type SmtpConfig = {
    host: string;
    port: number;
    secure: boolean;
    allowInvalidCertificate: boolean;
    useAuth: boolean;
    auth: {
        user: string;
        pass: string | undefined;
        accessToken: string | undefined;
    };
    sender: {
        name: string;
        email: string;
    };
};

const DEFAULT_JOB_TIMEOUT = 1000 * 60 * 10; // 10 minutes
const DEFAULT_EXPORT_JOB_TIMEOUT = 1000 * 60 * 30; // dashboard exports: 30 minutes

/** 逗号分隔的域名列表 → 小写、去空白的域名数组；未配置返回 undefined */
const parseDomainList = (value: string | undefined): string[] | undefined => {
    const entries = (value ?? '')
        .split(',')
        .map((entry) => entry.trim().toLowerCase())
        .filter((entry) => entry !== '');
    return entries.length > 0 ? entries : undefined;
};

const parseSandboxProvider = (
    value: string | undefined,
): AppRuntimeConfig['sandboxProvider'] => {
    // Normalized so deploy-tooling artifacts (case, stray whitespace) don't
    // crash boot; real typos still throw rather than silently running on e2b.
    const normalized = value?.trim().toLowerCase();
    if (!normalized) return 'e2b';
    if (normalized === 'e2b') return 'e2b';
    if (normalized === 'docker') return 'docker';
    if (normalized === 'lambda-microvm') return 'lambda-microvm';
    if (normalized === 'azure-sandboxes') return 'azure-sandboxes';
    if (normalized === 'gcp-cloud-run') return 'gcp-cloud-run';
    throw new ParseError(
        `Cannot parse environment variable "SANDBOX_PROVIDER". Value must be one of e2b, docker, lambda-microvm, azure-sandboxes, gcp-cloud-run but SANDBOX_PROVIDER=${value}`,
    );
};

const parseDataAppOtelConfig = (): DataAppOtelConfig => {
    const exportIntervalMs = Number(
        process.env.DATA_APP_OTEL_EXPORT_INTERVAL_MS || '1000',
    );
    return {
        enabled: process.env.DATA_APP_OTEL_TRACES_ENABLED === 'true',
        endpoint: process.env.DATA_APP_OTEL_EXPORTER_ENDPOINT || '',
        protocol:
            process.env.DATA_APP_OTEL_EXPORTER_PROTOCOL || 'http/protobuf',
        exportIntervalMs: Number.isFinite(exportIntervalMs)
            ? exportIntervalMs
            : 1000,
        auth:
            process.env.DATA_APP_OTEL_AUTH === 'gcp'
                ? {
                      type: 'gcp',
                      quotaProjectId:
                          process.env.DATA_APP_OTEL_GCP_QUOTA_PROJECT || null,
                  }
                : { type: 'none' },
    };
};

const parseAppRuntimeConfig = (siteUrl: string): AppRuntimeConfig => {
    const enabled = process.env.APPS_RUNTIME_ENABLED === 'true';
    const dataAppCodingAgent = (() => {
        const value = process.env.APPS_CODING_AGENT?.trim().toLowerCase();
        if (!value || value === 'claude') return 'claude' as const;
        if (value === 'codex') return 'codex' as const;
        throw new ParseError(
            `Cannot parse environment variable "APPS_CODING_AGENT". Value must be one of claude, codex but APPS_CODING_AGENT=${process.env.APPS_CODING_AGENT}`,
        );
    })();
    const appsBucket = process.env.APPS_S3_BUCKET;

    const baseS3Config = parseBaseS3Config();

    let s3: S3Config | null = null;

    if (baseS3Config) {
        const {
            endpoint: baseEndpoint,
            publicEndpoint: basePublicEndpoint,
            bucket: baseBucket,
            region: baseRegion,
            accessKey: baseAccessKey,
            secretKey: baseSecretKey,
            forcePathStyle: baseForcePathStyle,
            useCredentialsFrom: baseUseCredentialsFrom,
        } = baseS3Config;

        const bucket = appsBucket || baseBucket;
        const region = process.env.APPS_S3_REGION || baseRegion;
        const accessKey = process.env.APPS_S3_ACCESS_KEY || baseAccessKey;
        const secretKey = process.env.APPS_S3_SECRET_KEY || baseSecretKey;

        s3 = {
            endpoint: baseEndpoint,
            publicEndpoint: basePublicEndpoint,
            forcePathStyle: baseForcePathStyle,
            bucket,
            region,
            accessKey,
            secretKey,
            useCredentialsFrom: baseUseCredentialsFrom,
        };
    }

    const sandboxIdleTimeoutMs = process.env.SANDBOX_IDLE_TIMEOUT_MS
        ? parseInt(process.env.SANDBOX_IDLE_TIMEOUT_MS, 10)
        : 30 * 60 * 1000;
    const sandboxSnapshotRetentionMs = process.env.SANDBOX_SNAPSHOT_RETENTION_MS
        ? parseInt(process.env.SANDBOX_SNAPSHOT_RETENTION_MS, 10)
        : 7 * 24 * 60 * 60 * 1000;
    // Lambda MicroVMs run in eu-west-1 (Ireland) �?the EU launch region.
    const lambdaMicroVmRegion =
        process.env.LAMBDA_MICROVM_REGION || 'eu-west-1';

    return {
        enabled,
        dataAppCodingAgent,
        lightdashOrigin: process.env.APP_RUNTIME_LIGHTDASH_ORIGIN || siteUrl,
        cdnOrigin: process.env.APP_RUNTIME_CDN_ORIGIN || null,
        previewOrigin: process.env.APP_RUNTIME_PREVIEW_ORIGIN || null,
        cspAllowedOrigins: (process.env.APP_RUNTIME_CSP_ALLOWED_ORIGINS || '')
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean),
        s3,
        e2bApiKey: process.env.E2B_API_KEY || null,
        e2bTemplateName:
            process.env.E2B_TEMPLATE_NAME || 'lightdash/lightdash-data-app',
        // Default to the running Lightdash version so prod always launches
        // sandboxes from the matching template build (the release workflow
        // guarantees this tag exists). Operators can override to roll back
        // or pin during incidents.
        e2bTemplateTag: process.env.E2B_TEMPLATE_TAG ?? (VERSION as string),
        e2bAiWritebackTemplateName:
            process.env.E2B_AI_WRITEBACK_TEMPLATE_NAME ||
            'lightdash-ai-writeback',
        e2bAiWritebackTemplateTag:
            process.env.E2B_AI_WRITEBACK_TEMPLATE_TAG ?? (VERSION as string),
        sandboxProvider: parseSandboxProvider(process.env.SANDBOX_PROVIDER),
        sandboxDockerImage:
            process.env.SANDBOX_DOCKER_IMAGE || 'lightdash-sandbox:local',
        sandboxAiWritebackDockerImage:
            process.env.SANDBOX_AI_WRITEBACK_DOCKER_IMAGE ||
            'lightdash-ai-writeback:local',
        sandboxAgentOnboardingDockerImage:
            process.env.SANDBOX_AGENT_ONBOARDING_DOCKER_IMAGE ||
            'lightdash-agent-onboarding:local',
        sandboxIdleTimeoutMs,
        sandboxSnapshotRetentionMs,
        lambdaMicroVm: {
            region: lambdaMicroVmRegion,
            executionRoleArn:
                process.env.LAMBDA_MICROVM_EXECUTION_ROLE_ARN || null,
            // Managed connectors are fixed, region-scoped ARNs (no list op). The
            // open `INTERNET_EGRESS` connector is the MVP egress; a custom VPC
            // connector (egress allowlist) is a later hardening.
            ingressConnectorArn:
                process.env.LAMBDA_MICROVM_INGRESS_CONNECTOR_ARN ||
                `arn:aws:lambda:${lambdaMicroVmRegion}:aws:network-connector:aws-network-connector:ALL_INGRESS`,
            egressConnectorArn:
                process.env.LAMBDA_MICROVM_EGRESS_CONNECTOR_ARN ||
                `arn:aws:lambda:${lambdaMicroVmRegion}:aws:network-connector:aws-network-connector:INTERNET_EGRESS`,
            maxIdleDurationSeconds: Math.floor(sandboxIdleTimeoutMs / 1000),
            suspendedDurationSeconds: Math.floor(
                sandboxSnapshotRetentionMs / 1000,
            ),
        },
        lambdaMicroVmDataAppImageArn:
            process.env.LAMBDA_MICROVM_DATA_APP_IMAGE_ARN || null,
        lambdaMicroVmAiWritebackImageArn:
            process.env.LAMBDA_MICROVM_AI_WRITEBACK_IMAGE_ARN || null,
        azureSandboxes: {
            subscriptionId: process.env.AZURE_SANDBOXES_SUBSCRIPTION_ID || null,
            resourceGroup: process.env.AZURE_SANDBOXES_RESOURCE_GROUP || null,
            region: process.env.AZURE_SANDBOXES_REGION || 'eastus2',
            apiVersion:
                process.env.AZURE_SANDBOXES_API_VERSION || '2026-02-01-preview',
            // AAD resource for the Sandboxes ADC data plane.
            tokenScope:
                process.env.AZURE_SANDBOXES_TOKEN_SCOPE ||
                'https://management.azuredevcompute.io/.default',
            resourceTier: process.env.AZURE_SANDBOXES_RESOURCE_TIER || 'M',
        },
        azureSandboxesDataAppGroup:
            process.env.AZURE_SANDBOXES_DATA_APP_GROUP || null,
        azureSandboxesDataAppDiskImage:
            process.env.AZURE_SANDBOXES_DATA_APP_DISK_IMAGE || null,
        gcpCloudRun: {
            sandboxUrl: process.env.GCP_CLOUD_RUN_SANDBOX_URL || null,
            sandboxSecret: process.env.GCP_CLOUD_RUN_SANDBOX_SECRET || null,
        },
        azureSandboxesAiWritebackGroup:
            process.env.AZURE_SANDBOXES_AI_WRITEBACK_GROUP || null,
        azureSandboxesAiWritebackDiskImage:
            process.env.AZURE_SANDBOXES_AI_WRITEBACK_DISK_IMAGE || null,
        e2bAgentOnboardingTemplateName:
            process.env.E2B_AGENT_ONBOARDING_TEMPLATE_NAME ||
            'lightdash-agent-onboarding',
        e2bAgentOnboardingTemplateTag:
            process.env.E2B_AGENT_ONBOARDING_TEMPLATE_TAG ??
            (VERSION as string),
        // The lean coding-agent image (sandboxes/ai-coding-agent), published per
        // release by the post-release workflow at the running version's tag �?
        // same pattern as the other templates. Operators can override the
        // name/tag (e.g. to pin, roll back, or point at the writeback image for
        // local dev before the lean image is built).
        e2bCodingAgentTemplateName:
            process.env.E2B_CODING_AGENT_TEMPLATE_NAME ||
            'lightdash-ai-coding-agent',
        e2bCodingAgentTemplateTag:
            process.env.E2B_CODING_AGENT_TEMPLATE_TAG ?? (VERSION as string),
        otel: parseDataAppOtelConfig(),
        dependencyRegistryHosts: (
            process.env.LIGHTDASH_APP_DEPENDENCY_REGISTRY_HOSTS ||
            'registry.npmjs.org'
        )
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
            .map((host) => {
                // These feed the sandbox egress allowlist �?fail loudly on
                // anything that isn't a plain hostname.
                if (!/^[a-zA-Z0-9][a-zA-Z0-9.-]*$/.test(host)) {
                    throw new ParseError(
                        `Cannot parse environment variable "LIGHTDASH_APP_DEPENDENCY_REGISTRY_HOSTS". "${host}" is not a valid hostname`,
                    );
                }
                return host;
            }),
        dependencyInstallTimeoutMs:
            getIntegerFromEnvironmentVariable(
                'LIGHTDASH_APP_DEPENDENCY_INSTALL_TIMEOUT_MS',
            ) ?? 120_000,
        dependencyMinReleaseAgeDays:
            getIntegerFromEnvironmentVariable(
                'LIGHTDASH_APP_DEPENDENCY_MIN_RELEASE_AGE_DAYS',
            ) ?? 0,
        dependencyMalwareCheckEnabled:
            process.env.LIGHTDASH_APP_DEPENDENCY_MALWARE_CHECK_ENABLED !==
            'false',
        sampleDataEnabled:
            process.env.LIGHTDASH_APP_SAMPLE_DATA_ENABLED !== 'false',
    };
};

export const parseConfig = (): LightdashConfig => {
    const lightdashSecret = process.env.LIGHTDASH_SECRET;
    if (!lightdashSecret) {
        throw new ParseError(
            `Must specify environment variable LIGHTDASH_SECRET. Keep this value hidden!`,
            {},
        );
    }
    const lightdashMode = process.env.LIGHTDASH_MODE;
    if (lightdashMode !== undefined && !isLightdashMode(lightdashMode)) {
        throw new ParseError(
            `Lightdash mode set by environment variable LIGHTDASH_MODE=${lightdashMode} is invalid. Must be one of ${Object.values(
                LightdashMode,
            )}`,
            {},
        );
    }

    const mode = lightdashMode || LightdashMode.DEFAULT;

    const siteUrl = process.env.SITE_URL || 'http://localhost:8080';
    if (
        process.env.NODE_ENV !== 'development' &&
        siteUrl.includes('localhost')
    ) {
        console.log(
            `WARNING: Using ${siteUrl} as the base SITE_URL for Lightdash. This is not suitable for production. Update with a top-level domain using https such as https://lightdash.mycompany.com`,
        );
    }

    const iframeAllowedDomains = getArrayFromCommaSeparatedList(
        'LIGHTDASH_IFRAME_EMBEDDING_DOMAINS',
    );
    const corsAllowedDomains = getArrayFromCommaSeparatedList(
        'LIGHTDASH_CORS_ALLOWED_DOMAINS',
    );
    const iframeEmbeddingEnabled = iframeAllowedDomains.length > 0;
    const corsEnabled = process.env.LIGHTDASH_CORS_ENABLED === 'true';
    const secureCookies = process.env.SECURE_COOKIES === 'true';
    const useSecureBrowser = process.env.USE_SECURE_BROWSER === 'true';
    const browserProtocol = useSecureBrowser ? 'wss' : 'ws';
    const browserEndpoint = useSecureBrowser
        ? `${browserProtocol}://${process.env.HEADLESS_BROWSER_HOST}`
        : `${browserProtocol}://${process.env.HEADLESS_BROWSER_HOST}:${process.env.HEADLESS_BROWSER_PORT}`;

    if (iframeEmbeddingEnabled && !secureCookies) {
        throw new ParameterError(
            'To enable iframe embedding, SECURE_COOKIES must be set to true',
        );
    }

    const rawCopilotConfig = {
        enabled: process.env.AI_COPILOT_ENABLED === 'true',
        debugLoggingEnabled:
            process.env.AI_COPILOT_DEBUG_LOGGING_ENABLED === 'true',
        telemetryEnabled: process.env.AI_COPILOT_TELEMETRY_ENABLED === 'true',
        requiresFeatureFlag:
            process.env.AI_COPILOT_REQUIRES_FEATURE_FLAG === 'true',
        askAiButtonEnabled: process.env.ASK_AI_BUTTON_ENABLED === 'true',
        defaultProvider:
            process.env.AI_DEFAULT_PROVIDER || DEFAULT_DEFAULT_AI_PROVIDER,
        providers: {
            azure: process.env.AZURE_AI_API_KEY
                ? {
                      endpoint: process.env.AZURE_AI_ENDPOINT,
                      apiKey: process.env.AZURE_AI_API_KEY,
                      apiVersion: process.env.AZURE_AI_API_VERSION,
                      deploymentName: process.env.AZURE_AI_DEPLOYMENT_NAME,
                      temperature: getFloatFromEnvironmentVariable(
                          'AZURE_AI_TEMPERATURE',
                      ),
                  }
                : undefined,
            openai: process.env.OPENAI_API_KEY
                ? {
                      apiKey: process.env.OPENAI_API_KEY,
                      modelName:
                          process.env.OPENAI_MODEL_NAME ||
                          DEFAULT_OPENAI_MODEL_NAME,
                      baseUrl: process.env.OPENAI_BASE_URL,
                      temperature:
                          getFloatFromEnvironmentVariable('OPENAI_TEMPERATURE'),
                      responsesApi: process.env.OPENAI_RESPONSES_API === 'true',
                  }
                : undefined,
            anthropic: process.env.ANTHROPIC_API_KEY
                ? {
                      apiKey: process.env.ANTHROPIC_API_KEY,
                      modelName:
                          process.env.ANTHROPIC_MODEL_NAME ||
                          DEFAULT_ANTHROPIC_MODEL_NAME,
                      temperature: getFloatFromEnvironmentVariable(
                          'ANTHROPIC_TEMPERATURE',
                      ),
                  }
                : undefined,
            openrouter: process.env.OPENROUTER_API_KEY
                ? {
                      apiKey: process.env.OPENROUTER_API_KEY,
                      modelName:
                          process.env.OPENROUTER_MODEL_NAME ||
                          DEFAULT_OPENROUTER_MODEL_NAME,
                      sortOrder: process.env.OPENROUTER_SORT_ORDER,
                      allowedProviders: getArrayFromCommaSeparatedList(
                          'OPENROUTER_ALLOWED_PROVIDERS',
                      ),
                      temperature: getFloatFromEnvironmentVariable(
                          'OPENROUTER_TEMPERATURE',
                      ),
                  }
                : undefined,
        },
        maxQueryLimit:
            getIntegerFromEnvironmentVariable('AI_COPILOT_MAX_QUERY_LIMIT') ||
            AI_DEFAULT_MAX_QUERY_LIMIT,
    };

    const copilotConfigParse =
        aiCopilotConfigSchema.safeParse(rawCopilotConfig);

    let copilotConfig: AiCopilotConfigSchemaType;
    if (!copilotConfigParse.success) {
        copilotConfig = rawCopilotConfig as AiCopilotConfigSchemaType;
        Sentry.captureException(copilotConfigParse.error);
        console.error(
            `Invalid AI copilot configuration: ${copilotConfigParse.error.message}`,
        );
    } else {
        copilotConfig = copilotConfigParse.data;
    }

    return {
        mode,
        cookieSameSite: iframeEmbeddingEnabled ? 'none' : 'lax',
        license: {
            licenseKey: process.env.LIGHTDASH_LICENSE_KEY || null,
        },
        security: {
            contentSecurityPolicy: {
                reportOnly: process.env.LIGHTDASH_CSP_REPORT_ONLY !== 'false', // defaults to true
                allowedDomains: getArrayFromCommaSeparatedList(
                    'LIGHTDASH_CSP_ALLOWED_DOMAINS',
                ),
                frameAncestors: iframeEmbeddingEnabled
                    ? iframeAllowedDomains
                    : [],
                reportUri: process.env.LIGHTDASH_CSP_REPORT_URI,
            },
            crossOriginResourceSharingPolicy: {
                enabled: corsEnabled,
                allowedDomains: corsEnabled ? corsAllowedDomains : [],
            },
        },
        smtp: process.env.EMAIL_SMTP_HOST
            ? {
                  host: process.env.EMAIL_SMTP_HOST,
                  port: parseInt(process.env.EMAIL_SMTP_PORT || '587', 10),
                  secure: process.env.EMAIL_SMTP_SECURE !== 'false', // defaults to true
                  allowInvalidCertificate:
                      process.env.EMAIL_SMTP_ALLOW_INVALID_CERT === 'true',
                  useAuth: process.env.EMAIL_SMTP_USE_AUTH !== 'false', // defaults to true
                  auth: {
                      user: process.env.EMAIL_SMTP_USER || '',
                      pass: process.env.EMAIL_SMTP_PASSWORD,
                      accessToken: process.env.EMAIL_SMTP_ACCESS_TOKEN,
                  },
                  sender: {
                      name: process.env.EMAIL_SMTP_SENDER_NAME || 'Lightdash',
                      email: process.env.EMAIL_SMTP_SENDER_EMAIL || '',
                  },
              }
            : undefined,
        // 自托管：硬关闭官�?PostHog / RudderStack，忽略相关环境变�?
        posthog: undefined,
        rudder: {
            writeKey: undefined,
            dataPlaneUrl: undefined,
        },
        umami: parseUmamiConfig(mode, siteUrl),
        sentry: {
            backend: {
                dsn: process.env.SENTRY_BE_DSN || process.env.SENTRY_DSN || '',
                securityReportUri:
                    process.env.SENTRY_BE_SECURITY_REPORT_URI || '',
            },
            frontend: {
                dsn: process.env.SENTRY_FE_DSN || process.env.SENTRY_DSN || '',
            },
            release: VERSION,
            environment:
                process.env.NODE_ENV === 'development' ? 'development' : mode,
            tracesSampleRate:
                getFloatFromEnvironmentVariable('SENTRY_TRACES_SAMPLE_RATE') ||
                0.1,
            profilesSampleRate:
                getFloatFromEnvironmentVariable(
                    'SENTRY_PROFILES_SAMPLE_RATE',
                ) || 0.2,
            anr: {
                enabled: process.env.SENTRY_ANR_ENABLED === 'true',
                captureStacktrace:
                    process.env.SENTRY_ANR_CAPTURE_STACKTRACE === 'true',
                timeout:
                    getIntegerFromEnvironmentVariable('SENTRY_ANR_TIMEOUT'),
            },
        },
        lightdashSecret,
        lightdashSecrets: Object.freeze({
            active: lightdashSecret,
            fallbacks: Object.freeze([]) as readonly string[],
            all: Object.freeze([lightdashSecret]) as readonly string[],
        }),
        secureCookies,
        cookiesMaxAgeHours: getIntegerFromEnvironmentVariable(
            'COOKIES_MAX_AGE_HOURS',
        ),
        trustProxy: process.env.TRUST_PROXY === 'true',
        database: {
            connectionUri: process.env.PGCONNECTIONURI,
            maxConnections:
                getIntegerFromEnvironmentVariable('PGMAXCONNECTIONS'),
            minConnections:
                getIntegerFromEnvironmentVariable('PGMINCONNECTIONS'),
        },
        auth: {
            pat: {
                enabled: process.env.DISABLE_PAT !== 'true',
                allowedOrgRoles:
                    parseOrganizationMemberRoleArray('PAT_ALLOWED_ORG_ROLES') ??
                    Object.values(OrganizationMemberRole),
                maxExpirationTimeInDays:
                    getIntegerFromEnvironmentVariable(
                        'PAT_MAX_EXPIRATION_TIME_IN_DAYS',
                    ) ?? undefined,
            },
            disablePasswordAuthentication:
                process.env.AUTH_DISABLE_PASSWORD_AUTHENTICATION === 'true',
            deviceLoginHintDomains: {
                wechat:
                    parseDomainList(process.env.LOGIN_HINT_WECHAT_DOMAINS) ??
                    DEFAULT_DEVICE_LOGIN_HINT_DOMAINS.wechat,
                dingtalk:
                    parseDomainList(process.env.LOGIN_HINT_DINGTALK_DOMAINS) ??
                    DEFAULT_DEVICE_LOGIN_HINT_DOMAINS.dingtalk,
            },
            enableGroupSync: process.env.AUTH_ENABLE_GROUP_SYNC === 'true',
            enableOidcLinking: process.env.AUTH_ENABLE_OIDC_LINKING === 'true',
            enableOidcToEmailLinking:
                process.env.AUTH_ENABLE_OIDC_TO_EMAIL_LINKING === 'true',
            google: {
                oauth2ClientId: process.env.AUTH_GOOGLE_OAUTH2_CLIENT_ID,
                oauth2ClientSecret:
                    process.env.AUTH_GOOGLE_OAUTH2_CLIENT_SECRET,
                loginPath: '/login/google',
                callbackPath: '/oauth/redirect/google',
                googleDriveApiKey: process.env.GOOGLE_DRIVE_API_KEY,
                enabled: process.env.AUTH_GOOGLE_ENABLED === 'true',
                enableGCloudADC: process.env.AUTH_ENABLE_GCLOUD_ADC === 'true',
            },
            okta: {
                oauth2Issuer: process.env.AUTH_OKTA_OAUTH_ISSUER,
                oauth2ClientId: process.env.AUTH_OKTA_OAUTH_CLIENT_ID,
                oauth2ClientSecret: process.env.AUTH_OKTA_OAUTH_CLIENT_SECRET,
                authorizationServerId:
                    process.env.AUTH_OKTA_AUTHORIZATION_SERVER_ID,
                extraScopes: process.env.AUTH_OKTA_EXTRA_SCOPES,
                oktaDomain: process.env.AUTH_OKTA_DOMAIN,
                callbackPath: '/oauth/redirect/okta',
                loginPath: '/login/okta',
            },
            oneLogin: {
                oauth2Issuer: process.env.AUTH_ONE_LOGIN_OAUTH_ISSUER,
                oauth2ClientId: process.env.AUTH_ONE_LOGIN_OAUTH_CLIENT_ID,
                oauth2ClientSecret:
                    process.env.AUTH_ONE_LOGIN_OAUTH_CLIENT_SECRET,
                callbackPath: '/oauth/redirect/oneLogin',
                loginPath: '/login/oneLogin',
            },
            azuread: {
                oauth2ClientId: process.env.AUTH_AZURE_AD_OAUTH_CLIENT_ID,
                oauth2ClientSecret:
                    process.env.AUTH_AZURE_AD_OAUTH_CLIENT_SECRET,
                oauth2TenantId: process.env.AUTH_AZURE_AD_OAUTH_TENANT_ID,
                callbackPath: '/oauth/redirect/azuread',
                loginPath: '/login/azuread',
                x509PublicKeyCertPath: process.env.AUTH_AZURE_AD_X509_CERT_PATH,
                x509PublicKeyCert: getPemFileContent(
                    process.env.AUTH_AZURE_AD_X509_CERT,
                ),
                privateKeyFilePath: process.env.AUTH_AZURE_AD_PRIVATE_KEY_PATH,
                privateKeyFile: getPemFileContent(
                    process.env.AUTH_AZURE_AD_PRIVATE_KEY,
                ),
                openIdConnectMetadataEndpoint:
                    process.env.AUTH_AZURE_AD_OIDC_METADATA_ENDPOINT ||
                    process.env.AUTH_AZURE_AD_OAUTH_TENANT_ID
                        ? `https://login.microsoftonline.com/${process.env.AUTH_AZURE_AD_OAUTH_TENANT_ID}/v2.0/.well-known/openid-configuration`
                        : undefined,
            },
            oidc: {
                callbackPath: '/oauth/redirect/oidc',
                loginPath: '/login/oidc',
                clientId: process.env.AUTH_OIDC_CLIENT_ID,
                clientSecret: process.env.AUTH_OIDC_CLIENT_SECRET,
                clientForceRedirect:
                    process.env.AUTH_OIDC_CLIENT_FORCE_REDIRECT === 'true',
                metadataDocumentEndpoint:
                    process.env.AUTH_OIDC_METADATA_DOCUMENT_URL,
                x509PublicKeyCertPath: process.env.AUTH_OIDC_X509_CERT_PATH,
                x509PublicKeyCert: getPemFileContent(
                    process.env.AUTH_OIDC_X509_CERT,
                ),
                privateKeyFilePath: process.env.AUTH_OIDC_PRIVATE_KEY_PATH,
                privateKeyFile: getPemFileContent(
                    process.env.AUTH_OIDC_PRIVATE_KEY,
                ),
                authSigningAlg:
                    process.env.AUTH_OIDC_AUTH_SIGNING_ALG || 'RS256',
                authMethod:
                    (process.env.AUTH_OIDC_AUTH_METHOD as ClientAuthMethod) ||
                    'client_secret_basic',
                scopes: process.env.AUTH_OIDC_SCOPES,
            },
            snowflake: {
                clientId: process.env.SNOWFLAKE_OAUTH_CLIENT_ID,
                clientSecret: process.env.SNOWFLAKE_OAUTH_CLIENT_SECRET,
                authorizationEndpoint:
                    process.env.SNOWFLAKE_OAUTH_AUTHORIZATION_ENDPOINT,
                tokenEndpoint: process.env.SNOWFLAKE_OAUTH_TOKEN_ENDPOINT,
                loginPath: '/login/snowflake',
                callbackPath: '/oauth/redirect/snowflake',
            },
            oauthServer: {
                accessTokenLifetime:
                    getIntegerFromEnvironmentVariable(
                        'AUTH_OAUTH_SERVER_ACCESS_TOKEN_LIFETIME',
                    ) || 60 * 60, // 1 hour
                refreshTokenLifetime:
                    getIntegerFromEnvironmentVariable(
                        'AUTH_OAUTH_SERVER_REFRESH_TOKEN_LIFETIME',
                    ) || 60 * 60 * 24 * 14, // 2 weeks
            },
        },
        // 自托管：硬关闭官�?Intercom / Pylon 客服组件
        intercom: {
            appId: '',
            apiBase: '',
        },
        pylon: {
            appId: '',
            identityVerificationSecret: undefined,
        },
        siteUrl,
        staticIp: process.env.STATIC_IP || '',
        lightdashCloudInstance: process.env.LIGHTDASH_CLOUD_INSTANCE,
        k8s: {
            nodeName: process.env.K8S_NODE_NAME,
            podName: process.env.K8S_POD_NAME,
            podNamespace: process.env.K8S_POD_NAMESPACE,
        },
        prometheus: {
            enabled: process.env.LIGHTDASH_PROMETHEUS_ENABLED === 'true',
            port:
                getIntegerFromEnvironmentVariable(
                    'LIGHTDASH_PROMETHEUS_PORT',
                ) ?? 9090,
            path: process.env.LIGHTDASH_PROMETHEUS_PATH || '/metrics',
            prefix: process.env.LIGHTDASH_PROMETHEUS_PREFIX,
            gcDurationBuckets: getFloatArrayFromEnvironmentVariable(
                'LIGHTDASH_GC_DURATION_BUCKETS',
            ),
            eventLoopMonitoringPrecision: getIntegerFromEnvironmentVariable(
                'LIGHTDASH_EVENT_LOOP_MONITORING_PRECISION',
            ),
            labels: getObjectFromEnvironmentVariable(
                'LIGHTDASH_PROMETHEUS_LABELS',
            ),
        },
        allowMultiOrgs: process.env.ALLOW_MULTIPLE_ORGS === 'true',
        maxPayloadSize: process.env.LIGHTDASH_MAX_PAYLOAD || '5mb',
        query: {
            maxLimit:
                getIntegerFromEnvironmentVariable(
                    'LIGHTDASH_QUERY_MAX_LIMIT',
                ) || 5000,
            defaultLimit:
                getIntegerFromEnvironmentVariable(
                    'LIGHTDASH_QUERY_DEFAULT_LIMIT',
                ) || 500,
            csvCellsLimit:
                getIntegerFromEnvironmentVariable(
                    'LIGHTDASH_CSV_CELLS_LIMIT',
                ) || 100000,
            // IANA tz id; aligns with Dockerfile default (Asia/Shanghai). Override with LIGHTDASH_QUERY_TIMEZONE, e.g. UTC.
            timezone: process.env.LIGHTDASH_QUERY_TIMEZONE || 'Asia/Shanghai',
            maxPageSize:
                getIntegerFromEnvironmentVariable(
                    'LIGHTDASH_QUERY_MAX_PAGE_SIZE',
                ) || 2500, // Defaults to default limit * 5
            useSqlPivotResults: process.env.USE_SQL_PIVOT_RESULTS === 'true',
            exportMaxRows:
                getIntegerFromEnvironmentVariable('EXPORT_MAX_ROWS') || 1000000,
            exportMaxPivotCells:
                getIntegerFromEnvironmentVariable('EXPORT_MAX_PIVOT_CELLS') ||
                2000000,
            dashboardExportMaxTotalRows:
                getIntegerFromEnvironmentVariable(
                    'DASHBOARD_EXPORT_MAX_TOTAL_ROWS',
                ) || 500000,
        },
        chart: {
            versionHistory: {
                daysLimit:
                    getIntegerFromEnvironmentVariable(
                        'LIGHTDASH_CHART_VERSION_HISTORY_DAYS_LIMIT',
                    ) || 3,
            },
        },
        pivotTable: {
            maxColumnLimit:
                getIntegerFromEnvironmentVariable(
                    'LIGHTDASH_PIVOT_TABLE_MAX_COLUMN_LIMIT',
                ) || 150,
        },
        headlessBrowser: {
            port: process.env.HEADLESS_BROWSER_PORT,
            host: process.env.HEADLESS_BROWSER_HOST,
            internalLightdashHost:
                process.env.INTERNAL_LIGHTDASH_HOST || siteUrl,
            browserEndpoint,
        },
        s3: parseBaseS3Config(),
        results: {
            cacheEnabled: process.env.RESULTS_CACHE_ENABLED === 'true',
            // Opt-in: gzip result files. New builds read both plain and gzipped objects,
            // older builds can only read plain ones, so keep it off until deployed.
            jsonlGzip: process.env.RESULTS_JSONL_GZIP === 'true',
            autocompleteEnabled:
                process.env.AUTOCOMPLETE_CACHE_ENABLED === 'true',
            cacheStateTimeSeconds: parseInt(
                process.env.CACHE_STALE_TIME_SECONDS || '86400', // A day in seconds
                10,
            ),
            s3: parseResultsS3Config(),
        },
        slack: {
            signingSecret: process.env.SLACK_SIGNING_SECRET,
            clientId: process.env.SLACK_CLIENT_ID,
            clientSecret: process.env.SLACK_CLIENT_SECRET,
            stateSecret: process.env.SLACK_STATE_SECRET || 'slack-state-secret',
            appToken: process.env.SLACK_APP_TOKEN,
            port: parseInt(process.env.SLACK_PORT || '4351', 10),
            socketMode: process.env.SLACK_SOCKET_MODE === 'true',
            channelsCachedTime: parseInt(
                process.env.SLACK_CHANNELS_CACHED_TIME || '600000',
                10,
            ), // 10 minutes
            supportUrl: process.env.SLACK_SUPPORT_URL || '',
        },
        scheduler: {
            enabled: process.env.SCHEDULER_ENABLED !== 'false',
            concurrency: parseInt(process.env.SCHEDULER_CONCURRENCY || '3', 10),
            jobTimeout: process.env.SCHEDULER_JOB_TIMEOUT
                ? parseInt(process.env.SCHEDULER_JOB_TIMEOUT, 10)
                : DEFAULT_JOB_TIMEOUT,
            exportJobTimeout: process.env.SCHEDULER_EXPORT_JOB_TIMEOUT
                ? parseInt(process.env.SCHEDULER_EXPORT_JOB_TIMEOUT, 10)
                : DEFAULT_EXPORT_JOB_TIMEOUT,
            screenshotTimeout: process.env.SCHEDULER_SCREENSHOT_TIMEOUT
                ? parseInt(process.env.SCHEDULER_SCREENSHOT_TIMEOUT, 10)
                : undefined,
            tasks: parseAndSanitizeSchedulerTasks(),
            queryHistory: {
                cleanup: {
                    enabled:
                        process.env.QUERY_HISTORY_CLEANUP_ENABLED !== 'false', // true by default
                    retentionDays:
                        getIntegerFromEnvironmentVariable(
                            'QUERY_HISTORY_RETENTION_DAYS',
                        ) || 30,
                    batchSize:
                        getIntegerFromEnvironmentVariable(
                            'QUERY_HISTORY_CLEANUP_BATCH_SIZE',
                        ) || 1000,
                    delayMs:
                        getIntegerFromEnvironmentVariable(
                            'QUERY_HISTORY_CLEANUP_DELAY_MS',
                        ) || 100,
                    maxBatches:
                        getIntegerFromEnvironmentVariable(
                            'QUERY_HISTORY_CLEANUP_MAX_BATCHES',
                        ) || 100,
                    schedule:
                        process.env.QUERY_HISTORY_CLEANUP_SCHEDULE ||
                        '0 2 * * *',
                },
            },
        },
        groups: {
            enabled: process.env.GROUPS_ENABLED === 'true',
        },
        extendedUsageAnalytics: {
            enabled: process.env.EXTENDED_USAGE_ANALYTICS === 'true',
        },
        logging: {
            level: parseLoggingLevel(
                process.env.LIGHTDASH_LOG_LEVEL ||
                    ((process.env.NODE_ENV || 'development') === 'development'
                        ? 'debug'
                        : 'http'),
            ),
            format: parseLoggingFormat(
                process.env.LIGHTDASH_LOG_FORMAT || 'pretty',
            ),
            outputs: (process.env.LIGHTDASH_LOG_OUTPUTS
                ? process.env.LIGHTDASH_LOG_OUTPUTS.split(',')
                : ['console']
            ).map(parseLoggingOutput),
            consoleFormat:
                process.env.LIGHTDASH_LOG_CONSOLE_FORMAT === undefined
                    ? undefined
                    : parseLoggingFormat(
                          process.env.LIGHTDASH_LOG_CONSOLE_FORMAT,
                      ),
            consoleLevel:
                process.env.LIGHTDASH_LOG_CONSOLE_LEVEL === undefined
                    ? undefined
                    : parseLoggingLevel(
                          process.env.LIGHTDASH_LOG_CONSOLE_LEVEL,
                      ),
            fileFormat:
                process.env.LIGHTDASH_LOG_FILE_FORMAT === undefined
                    ? undefined
                    : parseLoggingFormat(process.env.LIGHTDASH_LOG_FILE_FORMAT),
            fileLevel:
                process.env.LIGHTDASH_LOG_FILE_LEVEL === undefined
                    ? undefined
                    : parseLoggingLevel(process.env.LIGHTDASH_LOG_FILE_LEVEL),
            filePath: process.env.LIGHTDASH_LOG_FILE_PATH || './logs/all.log',
        },
        ai: {
            copilot: copilotConfig,
            analyticsProjectUuid: process.env.AI_ANALYTICS_PROJECT_UUID,
            analyticsDashboardUuid: process.env.AI_ANALYTICS_DASHBOARD_UUID,
        },
        embedding: {
            enabled: process.env.EMBEDDING_ENABLED === 'true',
            events: {
                enabled: process.env.EMBED_EVENT_SYSTEM_ENABLED === 'true',
                rateLimiting: {
                    maxEventsPerWindow:
                        getIntegerFromEnvironmentVariable(
                            'EMBED_EVENT_RATE_LIMIT_MAX_EVENTS',
                        ) || 10,
                    windowDurationMs:
                        getIntegerFromEnvironmentVariable(
                            'EMBED_EVENT_RATE_LIMIT_WINDOW_MS',
                        ) || 1000,
                },
                allowedOrigins: iframeAllowedDomains,
                enablePostMessage:
                    process.env.EMBED_EVENT_SYSTEM_POST_MESSAGE_ENABLED ===
                    'true',
            },
        },
        scim: {
            enabled: process.env.SCIM_ENABLED === 'true',
        },
        serviceAccount: {
            enabled: process.env.SERVICE_ACCOUNT_ENABLED === 'true',
        },
        github: {
            appName: process.env.GITHUB_APP_NAME || 'lightdash-app-dev',
            redirectDomain:
                process.env.GITHUB_REDIRECT_DOMAIN ||
                siteUrl.split('.')[0].split('//')[1],
        },
        gitlab: {
            clientId: process.env.GITLAB_CLIENT_ID,
            clientSecret: process.env.GITLAB_CLIENT_SECRET,
            redirectDomain:
                process.env.GITLAB_REDIRECT_DOMAIN ||
                siteUrl.split('.')[0].split('//')[1],
        },
        contentAsCode: {
            maxDownloads:
                getIntegerFromEnvironmentVariable('MAX_DOWNLOADS_AS_CODE') ||
                100,
        },
        appearance: {
            overrideColorPalette: getHexColorsFromEnvironmentVariable(
                process.env.OVERRIDE_COLOR_PALETTE_COLORS || undefined,
            ),
            // not required if overrideColorPalette is set
            overrideColorPaletteName: process.env.OVERRIDE_COLOR_PALETTE_NAME,
        },
        microsoftTeams: {
            enabled: process.env.MICROSOFT_TEAMS_ENABLED === 'true',
        },
        googleCloudPlatform: {
            projectId: process.env.GOOGLE_CLOUD_PROJECT_ID,
        },
        initialSetup: getInitialSetupConfig(),
        updateSetup: getUpdateSetupConfig(),
        mcp: {
            enabled: process.env.MCP_ENABLED === 'true',
            oauthRequiredScopes: (
                process.env.MCP_OAUTH_REQUIRED_SCOPES ?? 'mcp:read'
            )
                .split(',')
                .map((scope) => scope.trim())
                .filter((scope) => scope.length > 0),
            defaultProjectUuid: process.env.LIGHTDASH_PROJECT_UUID ?? null,
            // v1 对齐：trim 后判定；contact 空串/全空白回落默认文案
            dashboardStrict:
                (process.env.MCP_DASHBOARD_STRICT ?? '').trim() === 'true',
            dashboardContact:
                process.env.MCP_DASHBOARD_CONTACT?.trim() ||
                '请联系客服开通看板访问权限。',
        },
        customRoles: {
            enabled: process.env.CUSTOM_ROLES_ENABLED === 'true',
        },
        analyticsEmbedSecret: process.env.ANALYTICS_EMBED_SECRET,
        experimentalExplorerImprovements:
            process.env.EXPERIMENTAL_EXPLORER_IMPROVEMENTS === 'true',
        adminApi: {
            host: process.env.ADMIN_API_HOST,
            apiKey: process.env.ADMIN_API_KEY,
        },
        adminNest: {
            baseUrl:
                process.env.ADMIN_NEST_BASE_URL ||
                'http://admin-nest.prod:8000',
            timeoutMs:
                getIntegerFromEnvironmentVariable('ADMIN_NEST_TIMEOUT_MS') ||
                10000,
        },
        cdn: parseCdnConfig(),
        appRuntime: parseAppRuntimeConfig(siteUrl),
        softDelete: {
            enabled: process.env.SOFT_DELETE_ENABLED === 'true',
            retentionDays:
                getIntegerFromEnvironmentVariable(
                    'SOFT_DELETE_RETENTION_DAYS',
                ) ?? 30,
        },
    };
};

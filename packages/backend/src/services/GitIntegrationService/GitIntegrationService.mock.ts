import {
    AdditionalMetric,
    CustomDimensionType,
    CustomSqlDimension,
    DbtProjectType,
    DimensionType,
    MetricType,
    SupportedDbtVersions,
} from '@lightdash/common';
import { warehouseClientMock } from '../../utils/QueryBuilder/MetricQueryBuilder.mock';

export const PROJECT_MODEL = {
    getExploreFromCache: jest.fn(() => ({ ymlPath: 'path/to/schema.yml' })),
    getWarehouseCredentialsForProject: jest.fn(() => ({})),
    getWarehouseClientFromCredentials: jest.fn(() => warehouseClientMock),
    get: jest.fn(() =>
        Promise.resolve({
            projectUuid: 'projectUuid',
            dbtVersion: SupportedDbtVersions.V1_9,
            dbtConnection: {
                type: DbtProjectType.GITHUB,
                repository: 'owner/repo',
                branch: 'main',
                project_sub_path: 'path',
            },
        }),
    ),
    getWithSensitiveFields: jest.fn(() =>
        Promise.resolve({
            dbtConnection: {
                type: DbtProjectType.GITHUB,
                repository: 'owner/repo',
                branch: 'main',
                project_sub_path: 'path',
                personal_access_token: 'personal-access-token',
            },
        }),
    ),
};
export const SAVED_CHART_MODEL = {};
export const SPACE_MODEL = {};
export const GITHUB_APP_MODEL = {
    getInstallationId: jest.fn(() => Promise.resolve('installationId')),
    getAuth: jest.fn(() =>
        Promise.resolve({ token: 'token', refreshToken: 'refresh' }),
    ),
    updateAuth: jest.fn(),
};

// Mock schema file with comments, different multi-line strings, different types of quotes, different types of arrays
export const SCHEMA_YML = `
# comment at the top
version: 2
models:
  - name: table_a
    description: |
      # Description
      This table has basic information
    columns:
      - name: dim_a
        tests:
          - unique
          - not_null
        meta:
          metrics:
            metric_a:
              type: count_distinct
            metric_b:
              type: sum
  - name: table_b
    description: >-
      # Description
      This table has basic information
    columns:
      - name: dim_a
        tests: ["unique", 'not_null']
        meta:
          metrics:
            metric_a:
              type: count_distinct
            metric_b:
              type: sum
`;

export const CUSTOM_METRIC: AdditionalMetric = {
    name: 'new_metric',
    description: 'description',
    sql: 'sql',
    type: MetricType.AVERAGE,
    table: 'table_a',
    baseDimensionName: 'dim_a',
};

export const CUSTOM_DIMENSION: CustomSqlDimension = {
    id: 'amount_size',
    name: 'amount size',
    type: CustomDimensionType.SQL,
    table: 'table_a',
    sql: '${table_a.dim_a}',
    dimensionType: DimensionType.STRING,
};

export const EXPECTED_SCHEMA_YML_WITH_CUSTOM_METRIC = `# comment at the top
version: 2
models:
  - name: table_a
    description: |
      # Description
      This table has basic information
    columns:
      - name: dim_a
        tests:
          - unique
          - not_null
        meta:
          metrics:
            metric_a:
              type: count_distinct
            metric_b:
              type: sum
            new_metric:
              label: New metric
              description: description
              type: average
              format: '#,##0.000'
  - name: table_b
    description: >-
      # Description This table has basic information
    columns:
      - name: dim_a
        tests: [ "unique", 'not_null' ]
        meta:
          metrics:
            metric_a:
              type: count_distinct
            metric_b:
              type: sum
`;

export const EXPECTED_SCHEMA_YML_WITH_CUSTOM_DIMENSION = `\
# comment at the top
version: 2
models:
  - name: table_a
    description: |
      # Description
      This table has basic information
    columns:
      - name: dim_a
        tests:
          - unique
          - not_null
        meta:
          metrics:
            metric_a:
              type: count_distinct
            metric_b:
              type: sum
          additional_dimensions:
            amount_size:
              label: Amount size
              type: string
              sql: \${table_a.dim_a}
  - name: table_b
    description: >-
      # Description This table has basic information
    columns:
      - name: dim_a
        tests: [ "unique", 'not_null' ]
        meta:
          metrics:
            metric_a:
              type: count_distinct
            metric_b:
              type: sum
`;

// Repository file / directory responses returned by the provider clients
export const GIT_FILE_RESPONSE = {
    type: 'file' as const,
    content: 'file content',
    sha: 'file-sha',
    path: 'models/lightdash/my_model.yml',
};

export const GIT_DIRECTORY_RESPONSE = {
    type: 'directory' as const,
    entries: [
        {
            name: 'my_model.yml',
            path: 'models/lightdash/my_model.yml',
            type: 'file' as const,
            size: 120,
            sha: 'file-sha',
        },
        {
            name: 'other_model',
            path: 'models/lightdash/other_model',
            type: 'dir' as const,
            size: 0,
            sha: 'dir-sha',
        },
    ],
};

// Pull requests as returned by the provider clients
export const GIT_PULL_REQUESTS = [
    {
        title: 'Adds `new_metric` custom metric',
        url: 'https://github.com/owner/repo/pull/1',
        number: 1,
        state: 'merged' as const,
        createdAt: '2026-12-20T10:00:00Z',
        headBranch: 'lightdash-john-doe-aaaa',
        baseBranch: 'main',
        author: 'octocat',
    },
    {
        title: 'Adds `another_metric` custom metric',
        url: 'https://github.com/owner/repo/pull/2',
        number: 2,
        state: 'open' as const,
        createdAt: '2026-12-21T10:00:00Z',
        headBranch: 'lightdash-john-doe-bbbb',
        baseBranch: 'main',
        author: null,
    },
    {
        // Not created by a Lightdash write-back: filtered out
        title: 'chore: bump dependencies',
        url: 'https://github.com/owner/repo/pull/3',
        number: 3,
        state: 'closed' as const,
        createdAt: '2026-12-22T10:00:00Z',
        headBranch: 'chore/bump-dependencies',
        baseBranch: 'main',
        author: 'octocat',
    },
];

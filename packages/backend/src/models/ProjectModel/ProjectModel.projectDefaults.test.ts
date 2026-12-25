import { type ProjectDefaults } from '@lightdash/common';
import knex from 'knex';
import { MockClient, RawQuery, Tracker, getTracker } from 'knex-mock-client';
import { FunctionQueryMatcher } from 'knex-mock-client/types/mock-client';
import isEqual from 'lodash/isEqual';
import { lightdashConfigMock } from '../../config/lightdashConfig.mock';
import { ProjectTableName } from '../../database/entities/projects';
import { ChangesetModel } from '../ChangesetModel';
import { ProjectModel } from './ProjectModel';
import { encryptionUtilMock, projectUuid } from './ProjectModel.mock';

// Avoid loading the real warehouses package (it pulls in native modules that
// fail to load in this environment).
jest.mock('@lightdash/warehouses', () => ({
    SshTunnel: jest.fn(() => ({
        connect: jest.fn(),
        disconnect: jest.fn(),
    })),
    warehouseClientFromCredentials: jest.fn(() => ({
        runQuery: jest.fn(),
    })),
}));

const projectMatcher: FunctionQueryMatcher = ({
    sql,
    bindings,
}: RawQuery) =>
    sql.includes(ProjectTableName) &&
    bindings.some((binding) => isEqual(binding, projectUuid));

describe('ProjectModel project defaults', () => {
    const database = knex({ client: MockClient, dialect: 'pg' });

    const model = new ProjectModel({
        database,
        changesetModel: new ChangesetModel({ database }),
        lightdashConfig: lightdashConfigMock,
        encryptionUtil: encryptionUtilMock,
    });

    let tracker: Tracker;
    beforeAll(() => {
        tracker = getTracker();
    });
    afterEach(() => {
        tracker.reset();
    });

    test('should return null when the project has no defaults stored', async () => {
        tracker.on
            .select(projectMatcher)
            .response([{ project_defaults: null }]);

        const result = await model.findProjectDefaults(projectUuid);

        expect(result).toBeNull();
    });

    test('should return the stored defaults', async () => {
        const defaults: ProjectDefaults = {
            case_sensitive: false,
            column_totals: true,
        };
        tracker.on
            .select(projectMatcher)
            .response([{ project_defaults: defaults }]);

        const result = await model.findProjectDefaults(projectUuid);

        expect(result).toEqual(defaults);
    });

    test('should write the defaults as a plain object (jsonb), not a string', async () => {
        const defaults: ProjectDefaults = {
            case_sensitive: true,
            column_totals: false,
        };
        tracker.on
            .update(projectMatcher)
            .response([]);

        await model.updateProjectDefaults(projectUuid, defaults);

        expect(tracker.history.update).toHaveLength(1);
        const [updateQuery] = tracker.history.update;
        expect(updateQuery.bindings).toContainEqual(defaults);
        // The jsonb value must be bound as an object (the driver serialises
        // it), never as a pre-stringified JSON string.
        expect(updateQuery.bindings).not.toContain(JSON.stringify(defaults));
    });
});

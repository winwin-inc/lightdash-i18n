import {
    ChartSourceType,
    ContentType,
    ForbiddenError,
    ParameterError,
    SessionUser,
} from '@lightdash/common';

import { ContentModel } from '../../models/ContentModel/ContentModel';
import { ProjectModel } from '../../models/ProjectModel/ProjectModel';
import { SpaceModel } from '../../models/SpaceModel';
import { DashboardService } from '../DashboardService/DashboardService';
import { SavedChartService } from '../SavedChartsService/SavedChartService';
import { SavedSqlService } from '../SavedSqlService/SavedSqlService';
import { SpaceService } from '../SpaceService/SpaceService';
import { ContentService } from './ContentService';

const PROJECT_UUID = 'project-uuid';
const ORGANIZATION_UUID = 'organization-uuid';
const SPACE_UUID = 'space-uuid';
const USER_UUID = 'user-uuid';

// Private spaces are not visible to the user
const can = jest.fn(
    (_action: string, subject: { isPrivate?: boolean }) =>
        subject?.isPrivate !== true,
);
const cannot = jest.fn().mockReturnValue(false);

const user = {
    userUuid: USER_UUID,
    email: '13800000000@example.com',
    organizationUuid: ORGANIZATION_UUID,
    ability: {
        can,
        cannot,
    },
} as unknown as SessionUser;

describe('ContentService recycle bin', () => {
    const analytics = {
        track: jest.fn(),
    };

    const projectModel = {
        getSummary: jest
            .fn()
            .mockResolvedValue({ organizationUuid: ORGANIZATION_UUID }),
        getAllByOrganizationUuid: jest
            .fn()
            .mockResolvedValue([{ projectUuid: PROJECT_UUID }]),
    };

    const spaceModel = {
        getSpaceSummary: jest.fn().mockResolvedValue({
            uuid: SPACE_UUID,
            projectUuid: PROJECT_UUID,
            organizationUuid: ORGANIZATION_UUID,
            isPrivate: false,
        }),
        getUserSpacesAccess: jest.fn().mockResolvedValue({}),
    };

    const contentModel = {
        getContentSpaceUuid: jest.fn().mockResolvedValue(SPACE_UUID),
        softDeleteContent: jest.fn().mockResolvedValue(undefined),
        restoreContent: jest.fn().mockResolvedValue(undefined),
        permanentlyDeleteContent: jest.fn().mockResolvedValue(undefined),
        findDeletedContents: jest.fn().mockResolvedValue({ data: [] }),
    };

    const service = new ContentService({
        analytics: analytics as never,
        projectModel: projectModel as unknown as ProjectModel,
        contentModel: contentModel as unknown as ContentModel,
        spaceModel: spaceModel as unknown as SpaceModel,
        spaceService: {} as unknown as SpaceService,
        dashboardService: {} as unknown as DashboardService,
        savedChartService: {} as unknown as SavedChartService,
        savedSqlService: {} as unknown as SavedSqlService,
    });

    beforeEach(() => {
        jest.clearAllMocks();
        can.mockImplementation(
            (_action: string, subject: { isPrivate?: boolean }) =>
                subject?.isPrivate !== true,
        );
        cannot.mockReturnValue(false);
        projectModel.getSummary.mockResolvedValue({
            organizationUuid: ORGANIZATION_UUID,
        });
        projectModel.getAllByOrganizationUuid.mockResolvedValue([
            { projectUuid: PROJECT_UUID },
        ]);
        spaceModel.getSpaceSummary.mockResolvedValue({
            uuid: SPACE_UUID,
            projectUuid: PROJECT_UUID,
            organizationUuid: ORGANIZATION_UUID,
            isPrivate: false,
        });
        spaceModel.getUserSpacesAccess.mockResolvedValue({});
        contentModel.getContentSpaceUuid.mockResolvedValue(SPACE_UUID);
    });

    describe('delete', () => {
        test('soft-deletes a chart after checking the space access', async () => {
            await service.delete(user, PROJECT_UUID, {
                uuid: 'chart-uuid',
                contentType: ContentType.CHART,
                source: ChartSourceType.DBT_EXPLORE,
            });

            expect(contentModel.getContentSpaceUuid).toHaveBeenCalledWith({
                uuid: 'chart-uuid',
                contentType: ContentType.CHART,
            });
            expect(contentModel.softDeleteContent).toHaveBeenCalledWith(
                { uuid: 'chart-uuid', contentType: ContentType.CHART },
                USER_UUID,
            );
            expect(analytics.track).toHaveBeenCalledWith(
                expect.objectContaining({ event: 'content.soft_delete' }),
            );
        });

        test('rejects data apps', async () => {
            await expect(
                service.delete(user, PROJECT_UUID, {
                    uuid: 'app-uuid',
                    contentType: ContentType.DATA_APP,
                }),
            ).rejects.toThrow(ParameterError);
            expect(contentModel.softDeleteContent).not.toHaveBeenCalled();
        });

        test('throws ForbiddenError when the user cannot see the space', async () => {
            spaceModel.getSpaceSummary.mockResolvedValue({
                uuid: SPACE_UUID,
                projectUuid: PROJECT_UUID,
                organizationUuid: ORGANIZATION_UUID,
                isPrivate: true,
            });

            await expect(
                service.delete(user, PROJECT_UUID, {
                    uuid: 'dashboard-uuid',
                    contentType: ContentType.DASHBOARD,
                }),
            ).rejects.toThrow(ForbiddenError);
            expect(contentModel.softDeleteContent).not.toHaveBeenCalled();
        });

        test('throws ForbiddenError when the user cannot view the project', async () => {
            cannot.mockReturnValue(true);

            await expect(
                service.delete(user, PROJECT_UUID, {
                    uuid: 'dashboard-uuid',
                    contentType: ContentType.DASHBOARD,
                }),
            ).rejects.toThrow(ForbiddenError);
        });
    });

    describe('bulkDelete', () => {
        test('skips the items the caller has no access to', async () => {
            // the chart lives in a private space the user cannot see
            contentModel.getContentSpaceUuid.mockImplementation(async (item) =>
                item.uuid === 'chart-uuid' ? 'private-space' : SPACE_UUID,
            );
            spaceModel.getSpaceSummary.mockImplementation(async (spaceUuid) => ({
                uuid: spaceUuid,
                projectUuid: PROJECT_UUID,
                organizationUuid: ORGANIZATION_UUID,
                isPrivate: spaceUuid === 'private-space',
            }));

            const result = await service.bulkDelete(user, PROJECT_UUID, [
                {
                    uuid: 'chart-uuid',
                    contentType: ContentType.CHART,
                    source: ChartSourceType.DBT_EXPLORE,
                },
                {
                    uuid: 'dashboard-uuid',
                    contentType: ContentType.DASHBOARD,
                },
            ]);

            expect(result.deletedCount).toBe(1);
            expect(result.skipped).toHaveLength(1);
            expect(result.skipped[0]).toEqual(
                expect.objectContaining({
                    uuid: 'chart-uuid',
                    contentType: ContentType.CHART,
                }),
            );
        });
    });

    describe('findDeleted', () => {
        test('only queries the projects the user can view', async () => {
            contentModel.findDeletedContents.mockResolvedValue({
                data: [],
                pagination: {
                    page: 1,
                    pageSize: 10,
                    totalResults: 0,
                    totalPageCount: 0,
                },
            });

            await service.findDeleted(
                user,
                { projectUuids: [PROJECT_UUID, 'other-project-uuid'] },
                { page: 1, pageSize: 10 },
            );

            expect(contentModel.findDeletedContents).toHaveBeenCalledWith(
                expect.objectContaining({
                    projectUuids: [PROJECT_UUID],
                }),
                { page: 1, pageSize: 10 },
            );
        });
    });

    describe('restoreContent', () => {
        test('restores a soft-deleted dashboard', async () => {
            await service.restoreContent(user, PROJECT_UUID, {
                uuid: 'dashboard-uuid',
                contentType: ContentType.DASHBOARD,
            });

            expect(contentModel.restoreContent).toHaveBeenCalledWith({
                uuid: 'dashboard-uuid',
                contentType: ContentType.DASHBOARD,
            });
            expect(analytics.track).toHaveBeenCalledWith(
                expect.objectContaining({ event: 'content.restore' }),
            );
        });
    });

    describe('permanentlyDeleteContent', () => {
        test('permanently deletes a soft-deleted space', async () => {
            await service.permanentlyDeleteContent(user, PROJECT_UUID, {
                uuid: SPACE_UUID,
                contentType: ContentType.SPACE,
            });

            expect(contentModel.permanentlyDeleteContent).toHaveBeenCalledWith({
                uuid: SPACE_UUID,
                contentType: ContentType.SPACE,
            });
            expect(analytics.track).toHaveBeenCalledWith(
                expect.objectContaining({ event: 'content.permanent_delete' }),
            );
        });
    });
});

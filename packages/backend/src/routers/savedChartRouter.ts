import { getObjectValue } from '@lightdash/common';
import express from 'express';
import {
    allowApiKeyAuthentication,
    isAuthenticated,
    unauthorisedInDemo,
} from '../controllers/authentication';
import { getUmamiRequestContext } from '../analytics/umami/requestContext';

export const savedChartRouter = express.Router();

// Mirrors `LIGHTDASH_CHART_PAGE_HEADER` in frontend `hooks/useSavedQuery.ts`.
// Kept local to avoid a cross-package build dependency on @lightdash/common.
// Only the standalone chart page sends this header, which opts the request
// into `saved_chart.view` analytics tracking. The header alone is not enough:
// the request must also come from the web client (ALS `client === 'web'`), so a
// headless screenshot of the same minimal page (client='headless') is not counted.
const LIGHTDASH_CHART_PAGE_HEADER = 'X-Lightdash-Chart-Page';

savedChartRouter.get(
    '/:savedQueryUuidOrSlug',
    allowApiKeyAuthentication,
    isAuthenticated,
    async (req, res, next) => {
        const client = getUmamiRequestContext()?.client;
        const trackView =
            req.header(LIGHTDASH_CHART_PAGE_HEADER) === '1' &&
            client === 'web';
        req.services
            .getSavedChartService()
            .get(
                getObjectValue(req.params, 'savedQueryUuidOrSlug'),
                req.account!,
                { trackView },
            )
            .then((results) => {
                res.json({
                    status: 'ok',
                    results,
                });
            })
            .catch(next);
    },
);

savedChartRouter.get(
    '/:savedQueryUuid/views',
    allowApiKeyAuthentication,
    isAuthenticated,
    async (req, res, next) => {
        req.services
            .getSavedChartService()
            .getViewStats(
                req.user!,
                getObjectValue(req.params, 'savedQueryUuid'),
            )
            .then((results) => {
                res.json({
                    status: 'ok',
                    results,
                });
            })
            .catch(next);
    },
);

savedChartRouter.get(
    '/:savedQueryUuid/availableFilters',
    allowApiKeyAuthentication,
    isAuthenticated,
    async (req, res, next) => {
        // Get dashboardUuid from query parameter if provided
        const dashboardUuid =
            typeof req.query.dashboardUuid === 'string'
                ? req.query.dashboardUuid
                : undefined;
        req.services
            .getProjectService()
            .getAvailableFiltersForSavedQuery(
                req.account!,
                getObjectValue(req.params, 'savedQueryUuid'),
                dashboardUuid,
            )
            .then((results) => {
                res.json({
                    status: 'ok',
                    results,
                });
            })
            .catch(next);
    },
);

savedChartRouter.delete(
    '/:savedQueryUuid',
    allowApiKeyAuthentication,
    isAuthenticated,
    unauthorisedInDemo,
    async (req, res, next) => {
        req.services
            .getSavedChartService()
            .delete(req.user!, getObjectValue(req.params, 'savedQueryUuid'))
            .then(() => {
                res.json({
                    status: 'ok',
                    results: undefined,
                });
            })
            .catch(next);
    },
);

savedChartRouter.patch(
    '/:savedQueryUuid',
    allowApiKeyAuthentication,
    isAuthenticated,
    unauthorisedInDemo,
    async (req, res, next) => {
        req.services
            .getSavedChartService()
            .update(
                req.user!,
                getObjectValue(req.params, 'savedQueryUuid'),
                req.body,
            )
            .then((results) => {
                res.json({
                    status: 'ok',
                    results,
                });
            })
            .catch(next);
    },
);

savedChartRouter.patch(
    '/:savedQueryUuid/pinning',
    allowApiKeyAuthentication,
    isAuthenticated,
    unauthorisedInDemo,
    async (req, res, next) => {
        req.services
            .getSavedChartService()
            .togglePinning(
                req.user!,
                getObjectValue(req.params, 'savedQueryUuid'),
            )
            .then((results) => {
                res.json({
                    status: 'ok',
                    results,
                });
            })
            .catch(next);
    },
);

savedChartRouter.post(
    '/:savedQueryUuid/version',
    allowApiKeyAuthentication,
    isAuthenticated,
    unauthorisedInDemo,
    async (req, res, next) => {
        req.services
            .getSavedChartService()
            .createVersion(
                req.user!,
                getObjectValue(req.params, 'savedQueryUuid'),
                req.body,
            )
            .then((results) => {
                res.json({
                    status: 'ok',
                    results,
                });
            })
            .catch(next);
    },
);

savedChartRouter.get(
    '/:savedQueryUuid/schedulers',
    allowApiKeyAuthentication,
    isAuthenticated,
    async (req, res, next) => {
        try {
            res.json({
                status: 'ok',
                results: await req.services
                    .getSavedChartService()
                    .getSchedulers(
                        req.user!,
                        getObjectValue(req.params, 'savedQueryUuid'),
                    ),
            });
        } catch (e) {
            next(e);
        }
    },
);

savedChartRouter.post(
    '/:savedQueryUuid/schedulers',
    allowApiKeyAuthentication,
    isAuthenticated,
    unauthorisedInDemo,
    async (req, res, next) => {
        try {
            res.json({
                status: 'ok',
                results: await req.services
                    .getSavedChartService()
                    .createScheduler(
                        req.user!,
                        getObjectValue(req.params, 'savedQueryUuid'),
                        req.body,
                    ),
            });
        } catch (e) {
            next(e);
        }
    },
);

import { memo, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { Provider } from 'react-redux';
import { useParams } from 'react-router';

import ErrorState from '../components/common/ErrorState';
import Page from '../components/common/Page/Page';
import SuboptimalState from '../components/common/SuboptimalState/SuboptimalState';
import Explorer from '../components/Explorer';
import ExplorePanel from '../components/Explorer/ExplorePanel';
import SavedChartsHeader from '../components/Explorer/SavedChartsHeader';
import { explorerStore } from '../features/explorer/store';
import { MergeProvider } from '../features/mergeQuery/context/MergeContext';
import useDashboardStorage from '../hooks/dashboard/useDashboardStorage';
import { useExplorerQueryEffects } from '../hooks/useExplorerQueryEffects';
import { useSavedQuery } from '../hooks/useSavedQuery';
import useSearchParams from '../hooks/useSearchParams';
import useApp from '../providers/App/useApp';
import { defaultQueryExecution } from '../providers/Explorer/defaultState';
import ExplorerProvider from '../providers/Explorer/ExplorerProvider';
import { ExplorerSection } from '../providers/Explorer/types';

const SavedExplorerContent = memo<{ isEditMode: boolean }>(({ isEditMode }) => {
    // Run the query effects hook - orchestrates all query effects
    useExplorerQueryEffects();

    return (
        <Page
            title={undefined} // Will be set by SavedChartsHeader
            header={<SavedChartsHeader />}
            sidebar={<ExplorePanel />}
            isSidebarOpen={isEditMode}
            withFullHeight
            withPaddedContent
        >
            <Explorer />
        </Page>
    );
});

const SavedExplorer = () => {
    const { t } = useTranslation();
    const { health } = useApp();

    const { savedQueryUuid, mode } = useParams<{
        savedQueryUuid: string;
        mode?: string;
    }>();

    const isEditMode = mode === 'edit';

    const fromDashboard = useSearchParams('fromDashboard');

    const { setDashboardChartInfo } = useDashboardStorage();

    const { data, isInitialLoading, error } = useSavedQuery({
        id: savedQueryUuid,
        isChartPage: true,
    });

    useEffect(() => {
        // If the saved explore is part of a dashboard, set the dashboard chart info
        // so we can show the banner + the user can navigate back to the dashboard easily
        if (data && data.dashboardUuid && data.dashboardName) {
            setDashboardChartInfo({
                name: data.dashboardName,
                dashboardUuid: data.dashboardUuid,
            });
        }
    }, [data, setDashboardChartInfo]);

    if (isInitialLoading) {
        return (
            <div style={{ marginTop: '20px' }}>
                <SuboptimalState
                    title={t('pages_saved_explorer.loading')}
                    loading
                />
            </div>
        );
    }
    if (error) {
        return <ErrorState error={error.error} />;
    }

    return (
        <Provider store={explorerStore}>
            <MergeProvider
                savedMerge={data?.merge ?? null}
                readOnly={mode !== 'edit'}
            >
                <ExplorerProvider
                    isEditMode={isEditMode}
                    initialState={
                        data
                            ? {
                                  isEditMode,
                                  parameterReferences: Object.keys(
                                      data.parameters ?? {},
                                  ),
                                  parameterDefinitions: {},
                                  expandedSections: [
                                      ExplorerSection.VISUALIZATION,
                                  ],
                                  unsavedChartVersion: {
                                      tableName: data.tableName,
                                      chartConfig: data.chartConfig,
                                      metricQuery: data.metricQuery,
                                      tableConfig: data.tableConfig,
                                      pivotConfig: data.pivotConfig,
                                      parameters: data.parameters,
                                      merge: data.merge ?? null,
                                  },
                                  modals: {
                                      format: {
                                          isOpen: false,
                                      },
                                      additionalMetric: {
                                          isOpen: false,
                                      },
                                      customDimension: {
                                          isOpen: false,
                                      },
                                      writeBack: {
                                          isOpen: false,
                                      },
                                      itemDetail: {
                                          isOpen: false,
                                      },
                                      periodOverPeriodComparison: {
                                          isOpen: false,
                                      },
                                  },
                                  queryExecution: defaultQueryExecution,
                                  chartTablePagination: null,
                                  fromDashboard: fromDashboard ?? undefined,
                              }
                            : undefined
                    }
                    savedChart={data}
                    defaultLimit={health.data?.query.defaultLimit}
                >
                    <SavedExplorerContent isEditMode={isEditMode} />
                </ExplorerProvider>
            </MergeProvider>
        </Provider>
    );
};

export default SavedExplorer;

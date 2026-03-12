import type { GeneratedActionHandler } from './types';
import { runOpenAction } from './open';
import { runOpenUrlAction } from './open-url';
import { runViewDashboardsAction } from './view-dashboards';
import { runViewErrorMetricsAction } from './view-error-metrics';
import { runViewCreateChatMetricsAction } from './view-create-chat-metrics';
import { runCreateErrorRateDashboardAction } from './create-error-rate-dashboard';
import { runCreateErrorRateDashboardApiAction } from './create-error-rate-dashboard-api';
import { runQueryMetricsApiAction } from './query-metrics-api';
import { runListApiKeysAction } from './list-api-keys';
import { runListApplicationKeysAction } from './list-application-keys';
import { runCreateMonitorAction } from './create-monitor';
import { runViewSlosAction } from './view-slos';
import { runViewAlarmsAction } from './view-alarms';
import { runOpenApiKeysAction } from './open-api-keys';
import { runOpenApplicationKeysAction } from './open-application-keys';
import { runCreateApiKeyAction } from './create-api-key';
import { runCreateApplicationKeyAction } from './create-application-key';
import { runViewAlertsAction } from './view-alerts';
import { runViewMonitorsAction } from './view-monitors';
import { runViewLogsAction } from './view-logs';
import { runViewApmAction } from './view-apm';
import { runViewInfrastructureAction } from './view-infrastructure';
import { runViewIncidentsAction } from './view-incidents';
import { runSearchLogsAction } from './search-logs';

export const GENERATED_ACTION_IDS = [
  'open',
  'open_url',
  'view_dashboards',
  'view_error_metrics',
  'view_create_chat_metrics',
  'create_error_rate_dashboard',
  'create_error_rate_dashboard_api',
  'query_metrics_api',
  'list_api_keys',
  'list_application_keys',
  'create_monitor',
  'view_slos',
  'view_alarms',
  'open_api_keys',
  'open_application_keys',
  'create_api_key',
  'create_application_key',
  'view_alerts',
  'view_monitors',
  'view_logs',
  'view_apm',
  'view_infrastructure',
  'view_incidents',
  'search_logs',
] as const;

export const GENERATED_ACTION_HANDLERS: Record<string, GeneratedActionHandler> = {
  open: runOpenAction,
  open_url: runOpenUrlAction,
  view_dashboards: runViewDashboardsAction,
  view_error_metrics: runViewErrorMetricsAction,
  view_create_chat_metrics: runViewCreateChatMetricsAction,
  create_error_rate_dashboard: runCreateErrorRateDashboardAction,
  create_error_rate_dashboard_api: runCreateErrorRateDashboardApiAction,
  query_metrics_api: runQueryMetricsApiAction,
  list_api_keys: runListApiKeysAction,
  list_application_keys: runListApplicationKeysAction,
  create_monitor: runCreateMonitorAction,
  view_slos: runViewSlosAction,
  view_alarms: runViewAlarmsAction,
  open_api_keys: runOpenApiKeysAction,
  open_application_keys: runOpenApplicationKeysAction,
  create_api_key: runCreateApiKeyAction,
  create_application_key: runCreateApplicationKeyAction,
  view_alerts: runViewAlertsAction,
  view_monitors: runViewMonitorsAction,
  view_logs: runViewLogsAction,
  view_apm: runViewApmAction,
  view_infrastructure: runViewInfrastructureAction,
  view_incidents: runViewIncidentsAction,
  search_logs: runSearchLogsAction,
};

import { runToolAction } from './impl';

export const GENERATED_ACTION_IDS = [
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

export const GENERATED_ACTION_HANDLERS = Object.fromEntries(
  GENERATED_ACTION_IDS.map(actionId => [actionId, runToolAction])
);

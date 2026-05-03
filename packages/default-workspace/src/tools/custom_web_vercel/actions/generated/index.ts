import { runToolAction } from './impl';

export const GENERATED_ACTION_IDS = [
  'google_login_assist',
  'new_project',
  'view_projects',
  'view_project',
  'view_deployments',
  'view_domains',
  'deploy',
  'open_link',
  'verify_deployment',
] as const;

export const GENERATED_ACTION_HANDLERS = Object.fromEntries(
  GENERATED_ACTION_IDS.map(actionId => [actionId, runToolAction])
);

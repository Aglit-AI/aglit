import type { GeneratedActionHandler } from './types';
import { runGoogleLoginAssistAction } from './google-login-assist';
import { runOpenAction } from './open';
import { runNewProjectAction } from './new-project';
import { runViewProjectsAction } from './view-projects';
import { runViewProjectAction } from './view-project';
import { runViewDeploymentsAction } from './view-deployments';
import { runViewDomainsAction } from './view-domains';
import { runDeployAction } from './deploy';
import { runOpenLinkAction } from './open-link';
import { runVerifyDeploymentAction } from './verify-deployment';

export const GENERATED_ACTION_IDS = [
  'google_login_assist',
  'open',
  'new_project',
  'view_projects',
  'view_project',
  'view_deployments',
  'view_domains',
  'deploy',
  'open_link',
  'verify_deployment',
] as const;

export const GENERATED_ACTION_HANDLERS: Record<string, GeneratedActionHandler> = {
  google_login_assist: runGoogleLoginAssistAction,
  open: runOpenAction,
  new_project: runNewProjectAction,
  view_projects: runViewProjectsAction,
  view_project: runViewProjectAction,
  view_deployments: runViewDeploymentsAction,
  view_domains: runViewDomainsAction,
  deploy: runDeployAction,
  open_link: runOpenLinkAction,
  verify_deployment: runVerifyDeploymentAction,
};

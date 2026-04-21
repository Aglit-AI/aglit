import type { GeneratedActionHandler } from './types';
import { runOpenWorkspaceAction } from './open-workspace';
import { runViewMyIssuesAction } from './view-my-issues';
import { runSearchIssuesAction } from './search-issues';
import { runOpenIssueAction } from './open-issue';
import { runOpenProjectAction } from './open-project';

export const GENERATED_ACTION_IDS = [
  'open_workspace',
  'view_my_issues',
  'search_issues',
  'open_issue',
  'open_project',
] as const;

export const GENERATED_ACTION_HANDLERS: Record<string, GeneratedActionHandler> = {
  open_workspace: runOpenWorkspaceAction,
  view_my_issues: runViewMyIssuesAction,
  search_issues: runSearchIssuesAction,
  open_issue: runOpenIssueAction,
  open_project: runOpenProjectAction,
};

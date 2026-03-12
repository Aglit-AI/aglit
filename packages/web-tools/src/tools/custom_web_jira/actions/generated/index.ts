import type { GeneratedActionHandler } from './types';
import { runViewProjectsAction } from './view-projects';
import { runSearchIssuesAction } from './search-issues';
import { runOpenIssueAction } from './open-issue';

export const GENERATED_ACTION_IDS = [
  'view_projects',
  'search_issues',
  'open_issue',
] as const;

export const GENERATED_ACTION_HANDLERS: Record<string, GeneratedActionHandler> = {
  view_projects: runViewProjectsAction,
  search_issues: runSearchIssuesAction,
  open_issue: runOpenIssueAction,
};

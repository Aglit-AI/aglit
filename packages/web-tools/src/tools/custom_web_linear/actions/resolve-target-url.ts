type LinearAction =
  | 'open'
  | 'open_workspace'
  | 'view_my_issues'
  | 'search_issues'
  | 'open_issue'
  | 'open_project';

type LinearInputLike = {
  action: LinearAction;
  workspaceSlug?: string;
  query?: string;
  issueId?: string;
  projectId?: string;
};

export const resolveTargetUrl = (input: LinearInputLike, baseUrl: string): string => {
  if (input.action === 'open') return baseUrl;
  if (!input.workspaceSlug) throw new Error('workspaceSlug is required for this action.');

  const slug = input.workspaceSlug;
  if (input.action === 'open_workspace') return `${baseUrl}/${slug}`;
  if (input.action === 'view_my_issues') return `${baseUrl}/${slug}/my-issues`;
  if (input.action === 'search_issues') {
    if (!input.query) throw new Error('query is required for search_issues action.');
    return `${baseUrl}/${slug}/search?query=${encodeURIComponent(input.query)}`;
  }
  if (input.action === 'open_issue') {
    if (!input.issueId) throw new Error('issueId is required for open_issue action.');
    return `${baseUrl}/${slug}/issue/${encodeURIComponent(input.issueId)}`;
  }
  if (!input.projectId) throw new Error('projectId is required for open_project action.');
  return `${baseUrl}/${slug}/project/${encodeURIComponent(input.projectId)}`;
};

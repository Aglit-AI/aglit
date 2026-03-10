type JiraAction = 'open' | 'view_projects' | 'search_issues' | 'open_issue';

type JiraInputLike = {
  action: JiraAction;
  siteUrl?: string;
  query?: string;
  issueKey?: string;
};

const normalizeSiteUrl = (siteUrl: string): string => siteUrl.replace(/\/$/, '');

export const resolveTargetUrl = (input: JiraInputLike, fallbackUrl: string): string => {
  if (input.action === 'open') return fallbackUrl;
  if (!input.siteUrl) throw new Error('siteUrl is required for Jira workspace actions.');

  const siteUrl = normalizeSiteUrl(input.siteUrl);
  if (input.action === 'view_projects') return `${siteUrl}/jira/projects`;
  if (input.action === 'search_issues') {
    if (!input.query) throw new Error('query is required for search_issues action.');
    return `${siteUrl}/jira/issues/?jql=${encodeURIComponent(input.query)}`;
  }
  if (!input.issueKey) throw new Error('issueKey is required for open_issue action.');
  return `${siteUrl}/browse/${encodeURIComponent(input.issueKey)}`;
};

type NotionAction = 'open' | 'search' | 'open_page' | 'new_page' | 'google_login_assist';

type NotionInputLike = {
  action: NotionAction;
  query?: string;
  pageId?: string;
  pagePath?: string;
};

export const resolveTargetUrl = (
  input: NotionInputLike,
  baseUrl: string,
  loginUrl: string
): string => {
  if (input.action === 'open') return baseUrl;
  if (input.action === 'search') {
    if (!input.query) throw new Error('query is required for search action.');
    return `${baseUrl}/search?query=${encodeURIComponent(input.query)}`;
  }
  if (input.action === 'open_page') {
    if (input.pagePath) return `${baseUrl}/${input.pagePath.replace(/^\//, '')}`;
    if (input.pageId) return `${baseUrl}/${encodeURIComponent(input.pageId)}`;
    throw new Error('pageId or pagePath is required for open_page action.');
  }
  if (input.action === 'new_page') return `${baseUrl}/new`;
  return loginUrl;
};

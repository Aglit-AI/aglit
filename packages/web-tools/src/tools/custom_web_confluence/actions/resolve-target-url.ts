type ConfluenceAction = 'open' | 'search' | 'open_space' | 'open_page';

type ConfluenceInputLike = {
  action: ConfluenceAction;
  siteUrl?: string;
  query?: string;
  spaceKey?: string;
  pageId?: string;
  pagePath?: string;
};

const normalizeSiteUrl = (siteUrl: string): string => siteUrl.replace(/\/$/, '');

export const resolveTargetUrl = (input: ConfluenceInputLike, fallbackUrl: string): string => {
  if (input.action === 'open') return fallbackUrl;
  if (!input.siteUrl) throw new Error('siteUrl is required for Confluence workspace actions.');

  const siteUrl = normalizeSiteUrl(input.siteUrl);
  if (input.action === 'search') {
    if (!input.query) throw new Error('query is required for search action.');
    return `${siteUrl}/wiki/search?text=${encodeURIComponent(input.query)}`;
  }
  if (input.action === 'open_space') {
    if (!input.spaceKey) throw new Error('spaceKey is required for open_space action.');
    return `${siteUrl}/wiki/spaces/${encodeURIComponent(input.spaceKey)}`;
  }
  if (input.pagePath) return `${siteUrl}/wiki/${input.pagePath.replace(/^\//, '')}`;
  if (input.pageId) return `${siteUrl}/wiki/pages/${encodeURIComponent(input.pageId)}`;
  throw new Error('pageId or pagePath is required for open_page action.');
};

type ResolveTargetUrlArgs = {
  action: string;
  inputUrl?: string;
  monitorId?: string;
  query?: string;
  baseUrl: string;
  actionUrls: Record<string, string>;
  buildLogsSearchUrl: (baseUrl: string, query: string) => string;
  normalizeDatadogUrl: (rawUrl: string) => string;
};

export const resolveTargetUrl = ({
  action,
  inputUrl,
  monitorId,
  query,
  baseUrl,
  actionUrls,
  buildLogsSearchUrl,
  normalizeDatadogUrl,
}: ResolveTargetUrlArgs): string => {
  let targetUrl = actionUrls[action] || baseUrl;

  if (action === 'view_monitors' && (monitorId || query)) {
    const id = monitorId || query?.trim();
    if (!id) {
      throw new Error('A valid monitorId is required for viewing monitors by ID.');
    }
    targetUrl = `${baseUrl}/monitors/${id}`;
  }

  if (action === 'search_logs') {
    if (!query) {
      throw new Error('query is required for search_logs action.');
    }
    targetUrl = buildLogsSearchUrl(baseUrl, query);
  }

  if (action === 'open_url') {
    if (!inputUrl) {
      throw new Error('url is required for open_url action.');
    }
    targetUrl = normalizeDatadogUrl(inputUrl);
  }

  return targetUrl;
};

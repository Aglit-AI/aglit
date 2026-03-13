type McpProviderBrandingEntry = {
  id: string;
  endpointPatterns: string[];
  keywordPatterns?: string[];
  displayName: string;
  website: string;
  iconUrl: string;
};

const buildGoogleFaviconUrl = (website: string): string => {
  const withScheme = /^[a-z]+:\/\//i.test(website) ? website : `https://${website}`;
  const url = new URL(withScheme);
  const domain = url.hostname.trim().toLowerCase();
  return `https://www.google.com/s2/favicons?sz=64&domain_url=${encodeURIComponent(`https://${domain}`)}`;
};

const buildCatalogEntry = (
  id: string,
  endpointPatterns: string[],
  displayName: string,
  website: string,
  keywordPatterns?: string[]
): McpProviderBrandingEntry => ({
  id,
  endpointPatterns: endpointPatterns.map(pattern => pattern.toLowerCase()),
  ...(Array.isArray(keywordPatterns) && keywordPatterns.length > 0
    ? { keywordPatterns: keywordPatterns.map(pattern => pattern.toLowerCase()) }
    : {}),
  displayName,
  website,
  iconUrl: buildGoogleFaviconUrl(website),
});

export const MCP_PROVIDER_BRANDING_CATALOG: McpProviderBrandingEntry[] = [
  buildCatalogEntry(
    'notion',
    ['https://mcp.notion.com/mcp', 'mcp.notion.com/mcp'],
    'Notion',
    'https://www.notion.so',
    ['notion']
  ),
  buildCatalogEntry(
    'linear',
    ['https://mcp.linear.app/mcp', 'mcp.linear.app/mcp'],
    'Linear',
    'https://linear.app',
    ['linear']
  ),
  buildCatalogEntry(
    'github',
    ['https://api.githubcopilot.com/mcp/', 'api.githubcopilot.com/mcp'],
    'GitHub',
    'https://github.com',
    ['github', 'copilot']
  ),
  buildCatalogEntry(
    'slack',
    ['https://mcp.slack.com/mcp', 'mcp.slack.com/mcp'],
    'Slack',
    'https://slack.com',
    ['slack']
  ),
];

const normalizeValue = (value: unknown): string =>
  typeof value === 'string' ? value.trim().toLowerCase() : '';

export const resolveMcpProviderBrandingCatalogEntry = (params: {
  endpoint?: string | null;
  providerId?: string | null;
  providerName?: string | null;
  description?: string | null;
}): McpProviderBrandingEntry | null => {
  const endpoint = normalizeValue(params.endpoint);
  const haystack = [
    normalizeValue(params.providerId),
    normalizeValue(params.providerName),
    normalizeValue(params.description),
    endpoint,
  ]
    .filter(Boolean)
    .join(' ');

  for (const entry of MCP_PROVIDER_BRANDING_CATALOG) {
    const endpointMatch = entry.endpointPatterns.some(pattern => endpoint.includes(pattern));
    if (endpointMatch) {
      return entry;
    }
    if (entry.keywordPatterns?.some(pattern => haystack.includes(pattern))) {
      return entry;
    }
  }
  return null;
};

export type { McpProviderBrandingEntry };

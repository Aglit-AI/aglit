type SearchConsoleAction = 'open' | 'open_sitemaps' | 'submit_sitemap' | 'inspect_url';

type InputLike = {
  action: SearchConsoleAction;
  propertyUrl?: string;
  inspectionUrl?: string;
};

type BuildSitemapsUrl = (propertyUrl: string) => string;
type BuildInspectionUrl = (propertyUrl: string, inspectionUrl: string) => string;

export const resolveTargetUrl = (
  input: InputLike,
  homeUrl: string,
  buildSitemapsUrl: BuildSitemapsUrl,
  buildInspectionUrl: BuildInspectionUrl
): string => {
  if (input.action === 'open') return homeUrl;
  if (input.action === 'open_sitemaps' || input.action === 'submit_sitemap') {
    if (!input.propertyUrl) throw new Error('propertyUrl is required for this action.');
    return buildSitemapsUrl(input.propertyUrl);
  }
  if (!input.propertyUrl || !input.inspectionUrl) {
    throw new Error('propertyUrl and inspectionUrl are required for inspect_url.');
  }
  return buildInspectionUrl(input.propertyUrl, input.inspectionUrl);
};

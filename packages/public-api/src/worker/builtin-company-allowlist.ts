export type BuiltinCompanyAllowlistEntry = {
  companyId: string;
  companyName: string;
  companyLogoUrl?: string;
};

// Keep this in sync with packages/enterprise-workspace/src/workspaces/*/manifest.ts.
export const BUILTIN_COMPANY_ALLOWLIST = new Map<string, BuiltinCompanyAllowlistEntry>([
  ['a16z.com', { companyId: 'a16z.com', companyName: 'a16z' }],
  ['adobe.com', { companyId: 'adobe.com', companyName: 'Adobe' }],
  [
    'aglit.ai',
    {
      companyId: 'aglit.ai',
      companyName: 'Aglit AI, Inc.',
      companyLogoUrl: 'https://app.aglit.ai/logo.png',
    },
  ],
  ['airbnb.com', { companyId: 'airbnb.com', companyName: 'Airbnb' }],
  ['amazon.com', { companyId: 'amazon.com', companyName: 'Amazon' }],
  [
    'anthropic.com',
    {
      companyId: 'anthropic.com',
      companyName: 'Anthropic',
      companyLogoUrl: 'https://www.anthropic.com/favicon.ico',
    },
  ],
  ['apple.com', { companyId: 'apple.com', companyName: 'Apple' }],
  ['capitalone.com', { companyId: 'capitalone.com', companyName: 'Capital One' }],
  [
    'cartesia.ai',
    {
      companyId: 'cartesia.ai',
      companyName: 'Cartesia',
      companyLogoUrl: 'https://framerusercontent.com/images/5jGhWBgOI7ZZpIovFZnuwgRvVU.png',
    },
  ],
  ['coinbase.com', { companyId: 'coinbase.com', companyName: 'Coinbase' }],
  ['datadoghq.com', { companyId: 'datadoghq.com', companyName: 'Datadog' }],
  ['decagon.ai', { companyId: 'decagon.ai', companyName: 'Decagon' }],
  ['distill.com', { companyId: 'distill.com', companyName: 'Distill' }],
  ['figma.com', { companyId: 'figma.com', companyName: 'Figma' }],
  ['github.com', { companyId: 'github.com', companyName: 'GitHub' }],
  ['google.com', { companyId: 'google.com', companyName: 'Google' }],
  ['hubspot.com', { companyId: 'hubspot.com', companyName: 'HubSpot' }],
  ['intuitive.com', { companyId: 'intuitive.com', companyName: 'Intuitive' }],
  ['joinhandshake.com', { companyId: 'joinhandshake.com', companyName: 'Handshake' }],
  ['linear.app', { companyId: 'linear.app', companyName: 'Linear' }],
  ['linkedin.com', { companyId: 'linkedin.com', companyName: 'LinkedIn' }],
  [
    'meridian.ai',
    {
      companyId: 'meridian.ai',
      companyName: 'Meridian AI',
      companyLogoUrl: 'https://www.meridian.ai/favicons/fav-256.png',
    },
  ],
  ['meshy.ai', { companyId: 'meshy.ai', companyName: 'Meshy AI' }],
  ['meta.com', { companyId: 'meta.com', companyName: 'Meta' }],
  ['microsoft.com', { companyId: 'microsoft.com', companyName: 'Microsoft' }],
  ['netflix.com', { companyId: 'netflix.com', companyName: 'Netflix' }],
  ['netic.ai', { companyId: 'netic.ai', companyName: 'Netic' }],
  ['notion.so', { companyId: 'notion.so', companyName: 'Notion' }],
  ['nvidia.com', { companyId: 'nvidia.com', companyName: 'Nvidia' }],
  ['openai.com', { companyId: 'openai.com', companyName: 'OpenAI' }],
  ['pragma.io', { companyId: 'pragma.io', companyName: 'Pragma' }],
  ['reddit.com', { companyId: 'reddit.com', companyName: 'Reddit' }],
  ['salesforce.com', { companyId: 'salesforce.com', companyName: 'Salesforce' }],
  ['scale.com', { companyId: 'scale.com', companyName: 'Scale AI' }],
  ['shv.com', { companyId: 'shv.com', companyName: 'Sutter Hill Ventures' }],
  ['slack.com', { companyId: 'slack.com', companyName: 'Slack' }],
  ['stripe.com', { companyId: 'stripe.com', companyName: 'Stripe' }],
  ['uber.com', { companyId: 'uber.com', companyName: 'Uber' }],
  ['yelp.com', { companyId: 'yelp.com', companyName: 'Yelp' }],
]);

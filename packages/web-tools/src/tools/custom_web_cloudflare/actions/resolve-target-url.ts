type CloudflareAction =
  | 'open'
  | 'view_domains'
  | 'register_domain'
  | 'view_dns'
  | 'view_waf'
  | 'view_firewall_rules'
  | 'view_analytics'
  | 'view_security_analytics'
  | 'view_ssl'
  | 'view_workers'
  | 'view_pages'
  | 'view_r2'
  | 'view_zero_trust';

type CloudflareInputLike = {
  action: CloudflareAction;
  accountId?: string;
  domain?: string;
};

const DOMAIN_ACTIONS: CloudflareAction[] = [
  'view_dns',
  'view_waf',
  'view_firewall_rules',
  'view_analytics',
  'view_security_analytics',
  'view_ssl',
];

const ACCOUNT_ACTIONS: CloudflareAction[] = [
  'view_domains',
  'view_workers',
  'view_pages',
  'view_r2',
  'view_zero_trust',
];

export const resolveTargetUrl = (input: CloudflareInputLike, baseUrl: string): string => {
  const { action, accountId, domain } = input;
  if (action === 'open') return baseUrl;

  if (DOMAIN_ACTIONS.includes(action)) {
    if (!domain) throw new Error(`"domain" is required for action "${action}".`);
    if (!accountId) throw new Error(`"accountId" is required for action "${action}".`);
  }

  if (action === 'register_domain') {
    if (!domain) throw new Error('"domain" is required for action "register_domain".');
    if (!accountId) throw new Error('"accountId" is required for action "register_domain".');
    return `${baseUrl}/${accountId}/domains/register/${domain}`;
  }

  if (ACCOUNT_ACTIONS.includes(action) && !accountId) return baseUrl;
  const acct = accountId || '';

  if (action === 'view_domains') return `${baseUrl}/${acct}/domains`;
  if (action === 'view_dns') return `${baseUrl}/${acct}/${domain}/dns/records`;
  if (action === 'view_waf') return `${baseUrl}/${acct}/${domain}/security/waf`;
  if (action === 'view_firewall_rules')
    return `${baseUrl}/${acct}/${domain}/security/waf/firewall-rules`;
  if (action === 'view_analytics') return `${baseUrl}/${acct}/${domain}/analytics/traffic`;
  if (action === 'view_security_analytics')
    return `${baseUrl}/${acct}/${domain}/security/analytics`;
  if (action === 'view_ssl') return `${baseUrl}/${acct}/${domain}/ssl-tls`;
  if (action === 'view_workers') return `${baseUrl}/${acct}/workers`;
  if (action === 'view_pages') return `${baseUrl}/${acct}/pages`;
  if (action === 'view_r2') return `${baseUrl}/${acct}/r2`;
  if (action === 'view_zero_trust') return `${baseUrl}/${acct}/access`;
  return baseUrl;
};

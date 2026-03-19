import type { GeneratedActionHandler } from './types';
import { runOpenAction } from './open';
import { runViewDomainsAction } from './view-domains';
import { runRegisterDomainAction } from './register-domain';
import { runViewDnsAction } from './view-dns';
import { runViewWafAction } from './view-waf';
import { runViewFirewallRulesAction } from './view-firewall-rules';
import { runViewAnalyticsAction } from './view-analytics';
import { runViewSecurityAnalyticsAction } from './view-security-analytics';
import { runViewSslAction } from './view-ssl';
import { runViewWorkersAction } from './view-workers';
import { runViewPagesAction } from './view-pages';
import { runViewR2Action } from './view-r2';
import { runViewZeroTrustAction } from './view-zero-trust';

export const GENERATED_ACTION_IDS = [
  'open',
  'view_domains',
  'register_domain',
  'view_dns',
  'view_waf',
  'view_firewall_rules',
  'view_analytics',
  'view_security_analytics',
  'view_ssl',
  'view_workers',
  'view_pages',
  'view_r2',
  'view_zero_trust',
] as const;

export const GENERATED_ACTION_HANDLERS: Record<string, GeneratedActionHandler> = {
  open: runOpenAction,
  view_domains: runViewDomainsAction,
  register_domain: runRegisterDomainAction,
  view_dns: runViewDnsAction,
  view_waf: runViewWafAction,
  view_firewall_rules: runViewFirewallRulesAction,
  view_analytics: runViewAnalyticsAction,
  view_security_analytics: runViewSecurityAnalyticsAction,
  view_ssl: runViewSslAction,
  view_workers: runViewWorkersAction,
  view_pages: runViewPagesAction,
  view_r2: runViewR2Action,
  view_zero_trust: runViewZeroTrustAction,
};

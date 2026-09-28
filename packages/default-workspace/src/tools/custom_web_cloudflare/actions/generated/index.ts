import { runToolAction } from './impl';

export const GENERATED_ACTION_IDS = [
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

export const GENERATED_ACTION_HANDLERS = Object.fromEntries(
  GENERATED_ACTION_IDS.map(actionId => [actionId, runToolAction])
);

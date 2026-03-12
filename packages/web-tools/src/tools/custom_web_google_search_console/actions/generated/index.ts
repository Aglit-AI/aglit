import type { GeneratedActionHandler } from './types';
import { runOpenAction } from './open';
import { runOpenSitemapsAction } from './open-sitemaps';
import { runSubmitSitemapAction } from './submit-sitemap';
import { runInspectUrlAction } from './inspect-url';

export const GENERATED_ACTION_IDS = [
  'open',
  'open_sitemaps',
  'submit_sitemap',
  'inspect_url',
] as const;

export const GENERATED_ACTION_HANDLERS: Record<string, GeneratedActionHandler> = {
  open: runOpenAction,
  open_sitemaps: runOpenSitemapsAction,
  submit_sitemap: runSubmitSitemapAction,
  inspect_url: runInspectUrlAction,
};

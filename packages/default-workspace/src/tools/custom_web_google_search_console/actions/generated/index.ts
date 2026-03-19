import type { GeneratedActionHandler } from './types';
import { runOpenSitemapsAction } from './open-sitemaps';
import { runSubmitSitemapAction } from './submit-sitemap';
import { runInspectUrlAction } from './inspect-url';

export const GENERATED_ACTION_IDS = ['open_sitemaps', 'submit_sitemap', 'inspect_url'] as const;

export const GENERATED_ACTION_HANDLERS: Record<string, GeneratedActionHandler> = {
  open_sitemaps: runOpenSitemapsAction,
  submit_sitemap: runSubmitSitemapAction,
  inspect_url: runInspectUrlAction,
};

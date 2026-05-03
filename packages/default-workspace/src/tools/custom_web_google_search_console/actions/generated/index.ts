import { runToolAction } from './impl';

export const GENERATED_ACTION_IDS = ['open_sitemaps', 'submit_sitemap', 'inspect_url'] as const;

export const GENERATED_ACTION_HANDLERS = Object.fromEntries(
  GENERATED_ACTION_IDS.map(actionId => [actionId, runToolAction])
);

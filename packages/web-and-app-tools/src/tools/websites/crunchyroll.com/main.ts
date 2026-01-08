#!/usr/bin/env -S npx ts-node
import { runWebsiteTool } from '../../../shared/website-tool';

const config = {
  toolId: 'custom_view_crunchyroll',
  siteName: 'Crunchyroll',
  website: 'crunchyroll.com',
  baseUrl: 'https://crunchyroll.com',
};

runWebsiteTool(config).catch(error => {
  console.error('[custom_view_crunchyroll] Failed:', error);
  process.exitCode = 1;
});

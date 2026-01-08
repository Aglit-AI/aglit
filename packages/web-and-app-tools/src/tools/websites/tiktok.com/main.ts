#!/usr/bin/env -S npx ts-node
import { runWebsiteTool } from '../../../shared/website-tool';

const config = {
  toolId: 'custom_view_tiktok',
  siteName: 'TikTok',
  website: 'tiktok.com',
  baseUrl: 'https://tiktok.com',
};

runWebsiteTool(config).catch(error => {
  console.error('[custom_view_tiktok] Failed:', error);
  process.exitCode = 1;
});

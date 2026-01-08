#!/usr/bin/env -S npx ts-node
import { runWebsiteTool } from '../../../shared/website-tool';

const config = {
  toolId: 'custom_view_youtube',
  siteName: 'YouTube',
  website: 'youtube.com',
  baseUrl: 'https://youtube.com',
};

runWebsiteTool(config).catch(error => {
  console.error('[custom_view_youtube] Failed:', error);
  process.exitCode = 1;
});

#!/usr/bin/env -S npx ts-node
import { runWebsiteTool } from '../../../shared/website-tool';

const config = {
  toolId: 'custom_view_instagram',
  siteName: 'Instagram',
  website: 'instagram.com',
  baseUrl: 'https://instagram.com',
};

runWebsiteTool(config).catch(error => {
  console.error('[custom_view_instagram] Failed:', error);
  process.exitCode = 1;
});

#!/usr/bin/env -S npx ts-node
import { runWebsiteTool } from '../../../shared/website-tool';

const config = {
  toolId: 'custom_view_bbc',
  siteName: 'BBC',
  website: 'bbc.com',
  baseUrl: 'https://bbc.com',
};

runWebsiteTool(config).catch(error => {
  console.error('[custom_view_bbc] Failed:', error);
  process.exitCode = 1;
});

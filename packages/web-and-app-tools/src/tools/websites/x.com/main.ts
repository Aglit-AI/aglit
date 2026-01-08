#!/usr/bin/env -S npx ts-node
import { runWebsiteTool } from '../../../shared/website-tool';

const config = {
  toolId: 'custom_view_x',
  siteName: 'X',
  website: 'x.com',
  baseUrl: 'https://x.com',
};

runWebsiteTool(config).catch(error => {
  console.error('[custom_view_x] Failed:', error);
  process.exitCode = 1;
});

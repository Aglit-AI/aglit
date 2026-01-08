#!/usr/bin/env -S npx ts-node
import { runWebsiteTool } from '../../../shared/website-tool';

const config = {
  toolId: 'custom_view_yahoo',
  siteName: 'Yahoo',
  website: 'yahoo.com',
  baseUrl: 'https://yahoo.com',
};

runWebsiteTool(config).catch(error => {
  console.error('[custom_view_yahoo] Failed:', error);
  process.exitCode = 1;
});

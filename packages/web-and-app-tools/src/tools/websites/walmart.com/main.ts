#!/usr/bin/env -S npx ts-node
import { runWebsiteTool } from '../../../shared/website-tool';

const config = {
  toolId: 'custom_view_walmart',
  siteName: 'Walmart',
  website: 'walmart.com',
  baseUrl: 'https://walmart.com',
};

runWebsiteTool(config).catch(error => {
  console.error('[custom_view_walmart] Failed:', error);
  process.exitCode = 1;
});

#!/usr/bin/env -S npx ts-node
import { runWebsiteTool } from '../../../shared/website-tool';

const config = {
  toolId: 'custom_view_aliexpress',
  siteName: 'AliExpress',
  website: 'aliexpress.com',
  baseUrl: 'https://aliexpress.com',
};

runWebsiteTool(config).catch(error => {
  console.error('[custom_view_aliexpress] Failed:', error);
  process.exitCode = 1;
});

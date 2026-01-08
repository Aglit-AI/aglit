#!/usr/bin/env -S npx ts-node
import { runWebsiteTool } from '../../../shared/website-tool';

const config = {
  toolId: 'custom_view_microsoft',
  siteName: 'Microsoft',
  website: 'microsoft.com',
  baseUrl: 'https://microsoft.com',
};

runWebsiteTool(config).catch(error => {
  console.error('[custom_view_microsoft] Failed:', error);
  process.exitCode = 1;
});

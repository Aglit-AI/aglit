#!/usr/bin/env -S npx ts-node
import { runWebsiteTool } from '../../../shared/website-tool';

const config = {
  toolId: 'custom_view_doordash',
  siteName: 'DoorDash',
  website: 'doordash.com',
  baseUrl: 'https://doordash.com',
};

runWebsiteTool(config).catch(error => {
  console.error('[custom_view_doordash] Failed:', error);
  process.exitCode = 1;
});

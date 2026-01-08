#!/usr/bin/env -S npx ts-node
import { runWebsiteTool } from '../../../shared/website-tool';

const config = {
  toolId: 'custom_view_medium',
  siteName: 'Medium',
  website: 'medium.com',
  baseUrl: 'https://medium.com',
};

runWebsiteTool(config).catch(error => {
  console.error('[custom_view_medium] Failed:', error);
  process.exitCode = 1;
});

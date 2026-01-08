#!/usr/bin/env -S npx ts-node
import { runWebsiteTool } from '../../../shared/website-tool';

const config = {
  toolId: 'custom_view_netflix',
  siteName: 'Netflix',
  website: 'netflix.com',
  baseUrl: 'https://netflix.com',
};

runWebsiteTool(config).catch(error => {
  console.error('[custom_view_netflix] Failed:', error);
  process.exitCode = 1;
});

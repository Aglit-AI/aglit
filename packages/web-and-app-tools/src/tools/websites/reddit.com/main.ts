#!/usr/bin/env -S npx ts-node
import { runWebsiteTool } from '../../../shared/website-tool';

const config = {
  toolId: 'custom_view_reddit',
  siteName: 'Reddit',
  website: 'reddit.com',
  baseUrl: 'https://reddit.com',
};

runWebsiteTool(config).catch(error => {
  console.error('[custom_view_reddit] Failed:', error);
  process.exitCode = 1;
});

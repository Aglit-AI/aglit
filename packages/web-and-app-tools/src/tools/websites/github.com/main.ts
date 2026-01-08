#!/usr/bin/env -S npx ts-node
import { runWebsiteTool } from '../../../shared/website-tool';

const config = {
  toolId: 'custom_view_github',
  siteName: 'GitHub',
  website: 'github.com',
  baseUrl: 'https://github.com',
};

runWebsiteTool(config).catch(error => {
  console.error('[custom_view_github] Failed:', error);
  process.exitCode = 1;
});

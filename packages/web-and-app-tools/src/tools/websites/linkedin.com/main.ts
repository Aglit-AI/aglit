#!/usr/bin/env -S npx ts-node
import { runWebsiteTool } from '../../../shared/website-tool';

const config = {
  toolId: 'custom_view_linkedin',
  siteName: 'LinkedIn',
  website: 'linkedin.com',
  baseUrl: 'https://linkedin.com',
};

runWebsiteTool(config).catch(error => {
  console.error('[custom_view_linkedin] Failed:', error);
  process.exitCode = 1;
});

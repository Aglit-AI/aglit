#!/usr/bin/env -S npx ts-node
import { runWebsiteTool } from '../../../shared/website-tool';

const config = {
  toolId: 'custom_view_pinterest',
  siteName: 'Pinterest',
  website: 'pinterest.com',
  baseUrl: 'https://pinterest.com',
};

runWebsiteTool(config).catch(error => {
  console.error('[custom_view_pinterest] Failed:', error);
  process.exitCode = 1;
});

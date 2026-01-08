#!/usr/bin/env -S npx ts-node
import { runWebsiteTool } from '../../../shared/website-tool';

const config = {
  toolId: 'custom_view_amazon',
  siteName: 'Amazon',
  website: 'amazon.com',
  baseUrl: 'https://amazon.com',
};

runWebsiteTool(config).catch(error => {
  console.error('[custom_view_amazon] Failed:', error);
  process.exitCode = 1;
});

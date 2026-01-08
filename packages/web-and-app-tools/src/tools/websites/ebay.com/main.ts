#!/usr/bin/env -S npx ts-node
import { runWebsiteTool } from '../../../shared/website-tool';

const config = {
  toolId: 'custom_view_ebay',
  siteName: 'eBay',
  website: 'ebay.com',
  baseUrl: 'https://ebay.com',
};

runWebsiteTool(config).catch(error => {
  console.error('[custom_view_ebay] Failed:', error);
  process.exitCode = 1;
});

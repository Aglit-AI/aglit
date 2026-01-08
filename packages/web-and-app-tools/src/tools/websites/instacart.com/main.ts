#!/usr/bin/env -S npx ts-node
import { runWebsiteTool } from '../../../shared/website-tool';

const config = {
  toolId: 'custom_view_instacart',
  siteName: 'Instacart',
  website: 'instacart.com',
  baseUrl: 'https://instacart.com',
};

runWebsiteTool(config).catch(error => {
  console.error('[custom_view_instacart] Failed:', error);
  process.exitCode = 1;
});

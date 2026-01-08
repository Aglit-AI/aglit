#!/usr/bin/env -S npx ts-node
import { runWebsiteTool } from '../../../shared/website-tool';

const config = {
  toolId: 'custom_view_etsy',
  siteName: 'Etsy',
  website: 'etsy.com',
  baseUrl: 'https://etsy.com',
};

runWebsiteTool(config).catch(error => {
  console.error('[custom_view_etsy] Failed:', error);
  process.exitCode = 1;
});

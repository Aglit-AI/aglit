#!/usr/bin/env -S npx ts-node
import { runWebsiteTool } from '../../../shared/website-tool';

const config = {
  toolId: 'custom_view_hulu',
  siteName: 'Hulu',
  website: 'hulu.com',
  baseUrl: 'https://hulu.com',
};

runWebsiteTool(config).catch(error => {
  console.error('[custom_view_hulu] Failed:', error);
  process.exitCode = 1;
});

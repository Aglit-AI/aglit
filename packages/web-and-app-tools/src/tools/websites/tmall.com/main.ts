#!/usr/bin/env -S npx ts-node
import { runWebsiteTool } from '../../../shared/website-tool';

const config = {
  toolId: 'custom_view_tmall',
  siteName: 'Tmall',
  website: 'tmall.com',
  baseUrl: 'https://tmall.com',
};

runWebsiteTool(config).catch(error => {
  console.error('[custom_view_tmall] Failed:', error);
  process.exitCode = 1;
});

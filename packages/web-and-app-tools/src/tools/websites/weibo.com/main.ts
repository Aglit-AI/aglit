#!/usr/bin/env -S npx ts-node
import { runWebsiteTool } from '../../../shared/website-tool';

const config = {
  toolId: 'custom_view_weibo',
  siteName: 'Weibo',
  website: 'weibo.com',
  baseUrl: 'https://weibo.com',
};

runWebsiteTool(config).catch(error => {
  console.error('[custom_view_weibo] Failed:', error);
  process.exitCode = 1;
});

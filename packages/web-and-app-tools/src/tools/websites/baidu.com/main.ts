#!/usr/bin/env -S npx ts-node
import { runWebsiteTool } from '../../../shared/website-tool';

const config = {
  toolId: 'custom_view_baidu',
  siteName: 'Baidu',
  website: 'baidu.com',
  baseUrl: 'https://baidu.com',
};

runWebsiteTool(config).catch(error => {
  console.error('[custom_view_baidu] Failed:', error);
  process.exitCode = 1;
});

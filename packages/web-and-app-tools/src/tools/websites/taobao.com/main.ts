#!/usr/bin/env -S npx ts-node
import { runWebsiteTool } from '../../../shared/website-tool';

const config = {
  toolId: 'custom_view_taobao',
  siteName: 'Taobao',
  website: 'taobao.com',
  baseUrl: 'https://taobao.com',
};

runWebsiteTool(config).catch(error => {
  console.error('[custom_view_taobao] Failed:', error);
  process.exitCode = 1;
});

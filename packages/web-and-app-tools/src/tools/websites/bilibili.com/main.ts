#!/usr/bin/env -S npx ts-node
import { runWebsiteTool } from '../../../shared/website-tool';

const config = {
  toolId: 'custom_view_bilibili',
  siteName: 'Bilibili',
  website: 'bilibili.com',
  baseUrl: 'https://bilibili.com',
};

runWebsiteTool(config).catch(error => {
  console.error('[custom_view_bilibili] Failed:', error);
  process.exitCode = 1;
});

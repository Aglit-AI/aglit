#!/usr/bin/env -S npx ts-node
import { runWebsiteTool } from '../../../shared/website-tool';

const config = {
  toolId: 'custom_view_vk',
  siteName: 'VK',
  website: 'vk.com',
  baseUrl: 'https://vk.com',
};

runWebsiteTool(config).catch(error => {
  console.error('[custom_view_vk] Failed:', error);
  process.exitCode = 1;
});

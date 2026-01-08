#!/usr/bin/env -S npx ts-node
import { runWebsiteTool } from '../../../shared/website-tool';

const config = {
  toolId: 'custom_view_apple',
  siteName: 'Apple',
  website: 'apple.com',
  baseUrl: 'https://apple.com',
};

runWebsiteTool(config).catch(error => {
  console.error('[custom_view_apple] Failed:', error);
  process.exitCode = 1;
});

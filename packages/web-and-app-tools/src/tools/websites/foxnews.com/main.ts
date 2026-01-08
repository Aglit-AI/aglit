#!/usr/bin/env -S npx ts-node
import { runWebsiteTool } from '../../../shared/website-tool';

const config = {
  toolId: 'custom_view_foxnews',
  siteName: 'Fox News',
  website: 'foxnews.com',
  baseUrl: 'https://foxnews.com',
};

runWebsiteTool(config).catch(error => {
  console.error('[custom_view_foxnews] Failed:', error);
  process.exitCode = 1;
});

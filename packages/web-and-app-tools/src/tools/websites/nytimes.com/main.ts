#!/usr/bin/env -S npx ts-node
import { runWebsiteTool } from '../../../shared/website-tool';

const config = {
  toolId: 'custom_view_nytimes',
  siteName: 'The New York Times',
  website: 'nytimes.com',
  baseUrl: 'https://nytimes.com',
};

runWebsiteTool(config).catch(error => {
  console.error('[custom_view_nytimes] Failed:', error);
  process.exitCode = 1;
});

#!/usr/bin/env -S npx ts-node
import { runWebsiteTool } from '../../../shared/website-tool';

const config = {
  toolId: 'custom_view_wikipedia',
  siteName: 'Wikipedia',
  website: 'wikipedia.org',
  baseUrl: 'https://wikipedia.org',
};

runWebsiteTool(config).catch(error => {
  console.error('[custom_view_wikipedia] Failed:', error);
  process.exitCode = 1;
});

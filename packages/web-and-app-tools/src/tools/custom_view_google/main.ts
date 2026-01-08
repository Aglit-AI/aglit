#!/usr/bin/env -S npx ts-node
import { runWebsiteTool } from './shared/website-tool';

const config = {
  toolId: 'custom_view_google',
  siteName: 'Google',
  website: 'google.com',
  baseUrl: 'https://google.com',
};

runWebsiteTool(config).catch(error => {
  console.error('[custom_view_google] Failed:', error);
  process.exitCode = 1;
});

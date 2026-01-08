#!/usr/bin/env -S npx ts-node
import { runWebsiteTool } from '../../../shared/website-tool';

const config = {
  toolId: 'custom_view_facebook',
  siteName: 'Facebook',
  website: 'facebook.com',
  baseUrl: 'https://facebook.com',
};

runWebsiteTool(config).catch(error => {
  console.error('[custom_view_facebook] Failed:', error);
  process.exitCode = 1;
});

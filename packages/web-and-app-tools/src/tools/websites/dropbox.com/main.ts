#!/usr/bin/env -S npx ts-node
import { runWebsiteTool } from '../../../shared/website-tool';

const config = {
  toolId: 'custom_view_dropbox',
  siteName: 'Dropbox',
  website: 'dropbox.com',
  baseUrl: 'https://dropbox.com',
};

runWebsiteTool(config).catch(error => {
  console.error('[custom_view_dropbox] Failed:', error);
  process.exitCode = 1;
});

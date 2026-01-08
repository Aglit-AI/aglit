#!/usr/bin/env -S npx ts-node
import { runWebsiteTool } from '../../../shared/website-tool';

const config = {
  toolId: 'custom_view_cnn',
  siteName: 'CNN',
  website: 'cnn.com',
  baseUrl: 'https://cnn.com',
};

runWebsiteTool(config).catch(error => {
  console.error('[custom_view_cnn] Failed:', error);
  process.exitCode = 1;
});

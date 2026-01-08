#!/usr/bin/env -S npx ts-node
import { runWebsiteTool } from '../../../shared/website-tool';

const config = {
  toolId: 'custom_view_adobe',
  siteName: 'Adobe',
  website: 'adobe.com',
  baseUrl: 'https://adobe.com',
};

runWebsiteTool(config).catch(error => {
  console.error('[custom_view_adobe] Failed:', error);
  process.exitCode = 1;
});

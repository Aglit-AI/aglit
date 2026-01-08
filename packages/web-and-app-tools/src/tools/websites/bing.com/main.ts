#!/usr/bin/env -S npx ts-node
import { runWebsiteTool } from '../../../shared/website-tool';

const config = {
  toolId: 'custom_view_bing',
  siteName: 'Bing',
  website: 'bing.com',
  baseUrl: 'https://bing.com',
};

runWebsiteTool(config).catch(error => {
  console.error('[custom_view_bing] Failed:', error);
  process.exitCode = 1;
});

#!/usr/bin/env -S npx ts-node
import { runWebsiteTool } from '../../../shared/website-tool';

const config = {
  toolId: 'custom_view_quora',
  siteName: 'Quora',
  website: 'quora.com',
  baseUrl: 'https://quora.com',
};

runWebsiteTool(config).catch(error => {
  console.error('[custom_view_quora] Failed:', error);
  process.exitCode = 1;
});

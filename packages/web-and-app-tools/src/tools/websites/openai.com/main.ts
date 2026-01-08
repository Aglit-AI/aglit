#!/usr/bin/env -S npx ts-node
import { runWebsiteTool } from '../../../shared/website-tool';

const config = {
  toolId: 'custom_view_openai',
  siteName: 'OpenAI',
  website: 'openai.com',
  baseUrl: 'https://openai.com',
};

runWebsiteTool(config).catch(error => {
  console.error('[custom_view_openai] Failed:', error);
  process.exitCode = 1;
});

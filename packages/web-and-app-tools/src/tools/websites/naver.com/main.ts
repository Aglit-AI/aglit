#!/usr/bin/env -S npx ts-node
import { runWebsiteTool } from '../../../shared/website-tool';

const config = {
  toolId: 'custom_view_naver',
  siteName: 'Naver',
  website: 'naver.com',
  baseUrl: 'https://naver.com',
};

runWebsiteTool(config).catch(error => {
  console.error('[custom_view_naver] Failed:', error);
  process.exitCode = 1;
});

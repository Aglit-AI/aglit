#!/usr/bin/env -S npx ts-node
import { runWebsiteTool } from '../../../shared/website-tool';

const config = {
  toolId: 'custom_view_canva',
  siteName: 'Canva',
  website: 'canva.com',
  baseUrl: 'https://canva.com',
};

runWebsiteTool(config).catch(error => {
  console.error('[custom_view_canva] Failed:', error);
  process.exitCode = 1;
});

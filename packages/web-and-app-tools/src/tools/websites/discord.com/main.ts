#!/usr/bin/env -S npx ts-node
import { runWebsiteTool } from '../../../shared/website-tool';

const config = {
  toolId: 'custom_view_discord',
  siteName: 'Discord',
  website: 'discord.com',
  baseUrl: 'https://discord.com',
};

runWebsiteTool(config).catch(error => {
  console.error('[custom_view_discord] Failed:', error);
  process.exitCode = 1;
});

#!/usr/bin/env -S npx ts-node
import { runWebsiteTool } from '../../../shared/website-tool';

const config = {
  toolId: 'custom_view_twitch',
  siteName: 'Twitch',
  website: 'twitch.tv',
  baseUrl: 'https://twitch.tv',
};

runWebsiteTool(config).catch(error => {
  console.error('[custom_view_twitch] Failed:', error);
  process.exitCode = 1;
});

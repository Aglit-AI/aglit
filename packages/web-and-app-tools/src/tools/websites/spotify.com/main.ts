#!/usr/bin/env -S npx ts-node
import { runWebsiteTool } from '../../../shared/website-tool';

const config = {
  toolId: 'custom_view_spotify',
  siteName: 'Spotify',
  website: 'spotify.com',
  baseUrl: 'https://spotify.com',
};

runWebsiteTool(config).catch(error => {
  console.error('[custom_view_spotify] Failed:', error);
  process.exitCode = 1;
});

#!/usr/bin/env -S npx ts-node
import { runWebsiteTool } from '../../../shared/website-tool';

const config = {
  toolId: 'custom_view_zoom',
  siteName: 'Zoom',
  website: 'zoom.us',
  baseUrl: 'https://zoom.us',
};

runWebsiteTool(config).catch(error => {
  console.error('[custom_view_zoom] Failed:', error);
  process.exitCode = 1;
});

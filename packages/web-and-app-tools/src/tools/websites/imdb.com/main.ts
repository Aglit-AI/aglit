#!/usr/bin/env -S npx ts-node
import { runWebsiteTool } from '../../../shared/website-tool';

const config = {
  toolId: 'custom_view_imdb',
  siteName: 'IMDB',
  website: 'imdb.com',
  baseUrl: 'https://imdb.com',
};

runWebsiteTool(config).catch(error => {
  console.error('[custom_view_imdb] Failed:', error);
  process.exitCode = 1;
});

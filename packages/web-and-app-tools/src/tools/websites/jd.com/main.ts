#!/usr/bin/env -S npx ts-node
import { runWebsiteTool } from '../../../shared/website-tool';

const config = {
  toolId: 'custom_view_jd_com',
  siteName: 'JD.com',
  website: 'jd.com',
  baseUrl: 'https://jd.com',
};

runWebsiteTool(config).catch(error => {
  console.error('[custom_view_jd_com] Failed:', error);
  process.exitCode = 1;
});

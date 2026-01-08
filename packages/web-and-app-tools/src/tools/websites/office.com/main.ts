#!/usr/bin/env -S npx ts-node
import { runWebsiteTool } from '../../../shared/website-tool';

const config = {
  toolId: 'custom_view_office_com',
  siteName: 'Office.com',
  website: 'office.com',
  baseUrl: 'https://office.com',
};

runWebsiteTool(config).catch(error => {
  console.error('[custom_view_office_com] Failed:', error);
  process.exitCode = 1;
});

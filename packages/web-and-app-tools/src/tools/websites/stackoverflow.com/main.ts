#!/usr/bin/env -S npx ts-node
import { runWebsiteTool } from '../../../shared/website-tool';

const config = {
  toolId: 'custom_view_stack_overflow',
  siteName: 'Stack Overflow',
  website: 'stackoverflow.com',
  baseUrl: 'https://stackoverflow.com',
};

runWebsiteTool(config).catch(error => {
  console.error('[custom_view_stack_overflow] Failed:', error);
  process.exitCode = 1;
});

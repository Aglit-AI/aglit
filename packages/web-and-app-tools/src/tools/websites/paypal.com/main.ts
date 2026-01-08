#!/usr/bin/env -S npx ts-node
import { runWebsiteTool } from '../../../shared/website-tool';

const config = {
  toolId: 'custom_view_paypal',
  siteName: 'PayPal',
  website: 'paypal.com',
  baseUrl: 'https://paypal.com',
};

runWebsiteTool(config).catch(error => {
  console.error('[custom_view_paypal] Failed:', error);
  process.exitCode = 1;
});

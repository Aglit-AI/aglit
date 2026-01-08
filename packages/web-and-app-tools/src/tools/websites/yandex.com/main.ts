#!/usr/bin/env -S npx ts-node
import { runWebsiteTool } from '../../../shared/website-tool';

const config = {
  toolId: 'custom_view_yandex',
  siteName: 'Yandex',
  website: 'yandex.com',
  baseUrl: 'https://yandex.com',
};

runWebsiteTool(config).catch(error => {
  console.error('[custom_view_yandex] Failed:', error);
  process.exitCode = 1;
});

#!/usr/bin/env -S npx ts-node
import { runWebsiteTool } from '../../../shared/website-tool';

const config = {
  toolId: 'custom_view_weather_com',
  siteName: 'Weather.com',
  website: 'weather.com',
  baseUrl: 'https://weather.com',
};

runWebsiteTool(config).catch(error => {
  console.error('[custom_view_weather_com] Failed:', error);
  process.exitCode = 1;
});

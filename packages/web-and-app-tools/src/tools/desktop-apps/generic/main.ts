#!/usr/bin/env -S npx ts-node
import { runAppTool } from './shared/app-tool';

const config = {
  toolId: 'custom_view_app',
  appName: 'App',
};

runAppTool(config).catch(error => {
  console.error('[custom_view_app] Failed:', error);
  process.exitCode = 1;
});

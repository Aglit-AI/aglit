#!/usr/bin/env node
'use strict';
// The launcher selects the environment before installation/profile discovery.
const inheritedEnvironment = process.env.AGLIT_CLI_ENVIRONMENT;
if (inheritedEnvironment && inheritedEnvironment !== 'dev') {
  for (const key of [
    'AGLIT_API_SDK_IPC_CONFIG_PATH',
    'AGLIT_API_SDK_IPC_DIR',
    'AGLIT_SDK_IPC_CONFIG_PATH',
    'AGLIT_SDK_IPC_DIR',
    'AGLIT_SDK_MODULE_PATH',
    'AGLIT_SDK_XPC_SERVICE_NAME',
    'AGLIT_APP_SCHEME',
    'AGLIT_DESKTOP_ENVIRONMENT',
    'AGLIT_ELECTRON_USER_DATA_PATH',
    'AGLIT_PUBLIC_API_BASE_URL',
    'AGLIT_PUBLIC_API_URL',
    'AGLIT_RUNTIME_CHANNEL',
    'AGLIT_RUNTIME_MODE',
    'AGLIT_RUNTIME_ROOT',
    'AGLIT_USER_DATA_PATH',
  ]) delete process.env[key];
}
process.env.AGLIT_CLI_ENVIRONMENT = 'dev';
require('./aglit.cjs').run();

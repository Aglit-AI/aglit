'use strict';
Object.defineProperty(exports, '__esModule', { value: true });
exports.TOOLS_API_OPENAPI_PATH =
  exports.DESKTOP_API_OPENAPI_PATH =
  exports.createChat =
  exports.executeTool =
  exports.resolveLocalSdkConfigPath =
  exports.createLocalClient =
  exports.createDesktopClient =
    void 0;
const desktop_client_1 = require('./desktop-client');
Object.defineProperty(exports, 'createDesktopClient', {
  enumerable: true,
  get: function () {
    return desktop_client_1.createDesktopClient;
  },
});
const ipc_client_1 = require('./ipc-client');
Object.defineProperty(exports, 'createLocalClient', {
  enumerable: true,
  get: function () {
    return ipc_client_1.createLocalClient;
  },
});
Object.defineProperty(exports, 'resolveLocalSdkConfigPath', {
  enumerable: true,
  get: function () {
    return ipc_client_1.resolveLocalSdkConfigPath;
  },
});
const tools_execute_1 = require('./tools-execute');
Object.defineProperty(exports, 'executeTool', {
  enumerable: true,
  get: function () {
    return tools_execute_1.executeTool;
  },
});
const create_chat_1 = require('./create-chat');
Object.defineProperty(exports, 'createChat', {
  enumerable: true,
  get: function () {
    return create_chat_1.createChat;
  },
});
const openapi_paths_1 = require('./openapi-paths');
Object.defineProperty(exports, 'DESKTOP_API_OPENAPI_PATH', {
  enumerable: true,
  get: function () {
    return openapi_paths_1.DESKTOP_API_OPENAPI_PATH;
  },
});
Object.defineProperty(exports, 'TOOLS_API_OPENAPI_PATH', {
  enumerable: true,
  get: function () {
    return openapi_paths_1.TOOLS_API_OPENAPI_PATH;
  },
});

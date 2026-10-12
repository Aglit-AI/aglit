export { createDesktopClient, type DesktopClient, type FetchLike } from './desktop-client';
export { createLocalClient, callLocalSdk, type LocalSdkClient } from './local-client';
export {
  createLocalHttpClient,
  callLocalSdkHttp,
  LocalSdkHttpResponseError,
} from './local-http-client';
export {
  callLocalSdkIpc,
  closeLocalSdkIpcConnections,
  resolveLocalSdkConfigPath,
} from './ipc-client';
export {
  executeTool,
  executeTypedTool,
  type ExecuteToolInput,
  type ExecuteTypedToolInput,
  type ToolResultWithMeta,
} from './tools-execute';
export { executeToolRun, ToolRun, type ToolRunWaitOptions } from './tools-execute';
export { createChat, type CreateChatInput, type CreateChatAttachment } from './create-chat';
export { DESKTOP_API_OPENAPI_PATH, TOOLS_API_OPENAPI_PATH } from './openapi-paths';

export { LOCAL_SDK_HTTP_PINNED_CONFIG_VERSION } from './local-http-client';

export { executeNativeControl, unwrapNativeControlResult, type NativeControlRequest } from './native-controls';
export { adaptNativeControl } from './native-control-adapter';

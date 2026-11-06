/**
 * API module exports
 *
 * This module provides unified API abstractions for different contexts:
 * - localApi: direct local/Electron desktop transport
 * - RuntimeAPI: unified runtime operations across local desktop and remote contexts
 */

export * from './local-api';

export {
  RuntimeAPI,
  createRuntimeAPI,
  createDesktopRuntimeAPI,
  createPublicRemoteRuntimeAPI,
  createUserRemoteRuntimeAPI,
  detectContext,
  getExplicitEmployeeIdFromLocation,
} from './runtime-api';

export type {
  AuthCheckResponse,
  RuntimeAPIConfig,
  ChatContext,
  ChatSearchParams,
  GetChatResponse,
  InitSessionParams,
  InitSessionResponse,
  StopChatResponse,
} from './runtime-api';

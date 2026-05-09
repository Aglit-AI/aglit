/**
 * API module exports
 *
 * This module provides unified API abstractions for different contexts:
 * - RuntimeAPI: Unified runtime operations across desktop, user-remote, and public-remote
 */

export {
  RuntimeAPI,
  createRuntimeAPI,
  createDesktopRuntimeAPI,
  createPublicRemoteRuntimeAPI,
  createUserRemoteRuntimeAPI,
  detectContext,
  getExplicitAgentIdFromLocation,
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

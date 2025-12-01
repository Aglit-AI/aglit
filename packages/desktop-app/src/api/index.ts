/**
 * API module exports
 *
 * This module provides unified API abstractions for different contexts:
 * - ChatAPI: Unified chat operations across desktop, user-remote, and public-remote
 */

export {
  ChatAPI,
  createChatAPI,
  createDesktopChatAPI,
  createPublicRemoteChatAPI,
  createUserRemoteChatAPI,
  detectContext,
  getAgentIdFromWindow,
} from './chat-api';

export type {
  AuthCheckResponse,
  ChatAPIConfig,
  ChatContext,
  ChatSearchParams,
  GetChatResponse,
  InitSessionParams,
  InitSessionResponse,
  StopChatResponse,
} from './chat-api';

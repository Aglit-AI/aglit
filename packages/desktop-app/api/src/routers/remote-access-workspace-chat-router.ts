import {
  createRemoteAccessScopedChatRouters,
  type RemoteAccessPublicChatRouters,
} from './remote-access-scoped-chat-router.js';

export { type RemoteAccessPublicChatRouters } from './remote-access-scoped-chat-router.js';

export function createRemoteAccessWorkspaceChatRouters(): RemoteAccessPublicChatRouters {
  return createRemoteAccessScopedChatRouters({ scope: 'workspace' });
}

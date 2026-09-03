import type { SessionConversation } from '@aglit-ai/types';

import type { GetChatResponse } from '../../../api/runtime-api';
import { resolveRuntimeChatConversation } from './runtimeChatResponse';

const conversation = { id: 'session-1' } as SessionConversation;

describe('resolveRuntimeChatConversation', () => {
  it('resolves the conversation response shape', () => {
    expect(
      resolveRuntimeChatConversation({ conversation } as unknown as GetChatResponse)
    ).toBe(conversation);
  });

  it('resolves the chat response shape', () => {
    expect(resolveRuntimeChatConversation({ chat: conversation } as GetChatResponse)).toBe(
      conversation
    );
  });

  it('prefers conversation when both response fields exist', () => {
    const legacyConversation = { id: 'legacy-session' } as SessionConversation;
    expect(
      resolveRuntimeChatConversation({
        conversation,
        chat: legacyConversation,
      } as unknown as GetChatResponse)
    ).toBe(conversation);
  });

  it('returns undefined when neither response field exists', () => {
    expect(resolveRuntimeChatConversation({ success: true })).toBeUndefined();
    expect(resolveRuntimeChatConversation(undefined)).toBeUndefined();
  });
});

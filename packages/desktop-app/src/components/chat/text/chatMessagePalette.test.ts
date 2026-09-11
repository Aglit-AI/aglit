import type { SessionConversation } from '@aglit-ai/types';

import { getChatCardBubbleClass } from './ChatCard';
import { getChatCardKind } from './chatCardModel';

type Message = SessionConversation['messages'][number];

const message = (role: Message['role'], metadata: Record<string, unknown> = {}): Message =>
  ({ role, content: 'An update', metadata }) as Message;

it('keeps requester and multiple employee roles in exactly two sender palettes', () => {
  const requester = getChatCardBubbleClass(getChatCardKind(message('user')));
  const assistant = getChatCardBubbleClass(getChatCardKind(message('assistant')));
  const messages = [
    message('user'),
    message('assistant'),
    ...['manager', 'reviewer', 'employee'].map((role, index) =>
      message('user', {
        author: { kind: 'agent', id: `agent-${index}`, displayName: `Agent ${index}`, role },
      })
    ),
    message('assistant', { fromSpeakTool: true }),
    message('assistant', { fromRequestClarificationTool: true }),
    message('assistant', { fromRespondToUserTool: true }),
  ];

  const palettes = messages.map(item => getChatCardBubbleClass(getChatCardKind(item)));
  expect(requester).toContain('chat-message-user-bubble');
  expect(assistant).toContain('chat-message-assistant-plain');
  expect(new Set(palettes).size).toBe(2);
  expect(palettes[1]).toBe(assistant);
  expect(palettes.slice(2, 5).every(palette => palette === requester)).toBe(true);
  expect(palettes.slice(5).every(palette => palette === assistant)).toBe(true);
});

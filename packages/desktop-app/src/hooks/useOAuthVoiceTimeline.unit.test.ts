import { getVoiceSpeechEntries } from './useOAuthVoiceTimeline';
import type { SessionMessage, ToolExecutionRecord } from '@aglit-ai/types';

describe('audited voice output selection', () => {
  it('speaks final replies while leaving user messages, reasoning and hidden context silent', () => {
    const messages = [
      { role: 'user', content: 'Please help', timestamp: new Date() },
      {
        role: 'assistant',
        content: 'Internal progress',
        messageType: 'thought',
        timestamp: new Date(),
      },
      {
        role: 'assistant',
        content: 'Hidden instructions',
        messageType: 'message',
        hidden: true,
        timestamp: new Date(),
      },
      {
        role: 'assistant',
        content: 'Your three-step plan is ready.',
        messageType: 'message',
        timestamp: new Date(),
      },
    ] as SessionMessage[];
    expect(getVoiceSpeechEntries(messages, []).map(entry => entry.text)).toEqual([
      'Your three-step plan is ready.',
    ]);
  });
  it('speaks completed Speak actions but never other tools, pending speech, or failed actions', () => {
    const tool = (id: string, action: string, result: unknown, isError = false) =>
      ({
        id,
        toolName: 'p1_system',
        arguments: { action, text: id },
        result,
        isError,
      }) as ToolExecutionRecord;
    expect(
      getVoiceSpeechEntries(
        [],
        [
          tool('explicit speech', 'speak', {}),
          tool('terminal detail', 'wait', {}),
          tool('pending', 'speak', null),
          tool('failed', 'speak', {}, true),
        ]
      ).map(entry => entry.text)
    ).toEqual(['explicit speech']);
  });
});

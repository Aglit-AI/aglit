/** @jest-environment jsdom */
import { renderHook } from '@testing-library/react';
import { getVoiceSpeechEntries, useOAuthVoiceTimeline } from './useOAuthVoiceTimeline';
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

const time = (seconds: number) => new Date(seconds * 1000);
const user = (seconds: number) => ({ role: 'user', content: 'Question', timestamp: time(seconds) }) as SessionMessage;
const reply = (id: string, seconds: number, toolUseId?: string) => ({
  id, role: 'assistant', content: 'Your plan is ready.', messageType: 'message',
  timestamp: time(seconds), ...(toolUseId ? { toolUseId } : {}),
}) as SessionMessage;
const speech = (id: string, seconds: number) => ({
  id, toolName: 'p1_system', arguments: { action: 'speak', text: 'Your plan is ready.' },
  result: {}, isError: false, timestamp: time(seconds),
}) as ToolExecutionRecord;

describe('one playback per audited outcome', () => {
  const mount = (messages: SessionMessage[] = [], tools: ToolExecutionRecord[] = []) => {
    const speak = jest.fn();
    const hook = renderHook(({ messages, tools }) => useOAuthVoiceTimeline({
      enabled: true, scope: 'mike:2558', messages, tools, speak,
    }), { initialProps: { messages, tools } });
    return { ...hook, speak };
  };
  it('plays a linked final reply and Speak execution only once in the same update', () => {
    const hook = mount();
    hook.rerender({ messages: [reply('final', 2, 's1')], tools: [speech('s1', 1)] });
    expect(hook.speak.mock.calls).toEqual([['Your plan is ready.']]);
    hook.unmount();
  });
  it.each(['tool', 'message'])('does not replay when the matching %s record arrives separately', first => {
    const hook = mount([user(1)]);
    const messages = [user(1), reply('final', 3)];
    const tools = [speech('s1', 2)];
    hook.rerender({ messages: first === 'tool' ? [user(1)] : messages, tools: first === 'tool' ? tools : [] });
    hook.rerender({ messages, tools });
    expect(hook.speak.mock.calls).toEqual([['Your plan is ready.']]);
    hook.unmount();
  });
  it('does not replay after message hydration replaces its ID', () => {
    const hook = mount([user(1)]);
    hook.rerender({ messages: [user(1), reply('optimistic', 2)], tools: [] });
    hook.rerender({ messages: [user(1), reply('durable', 2)], tools: [speech('s1', 2)] });
    expect(hook.speak).toHaveBeenCalledTimes(1);
    hook.unmount();
  });
  it('allows the same answer in a later user turn', () => {
    const hook = mount([user(1)]);
    const firstMessages = [user(1), reply('first', 2, 's1')];
    hook.rerender({ messages: firstMessages, tools: [speech('s1', 2)] });
    hook.rerender({ messages: [...firstMessages, user(3), reply('second', 4, 's2')],
      tools: [speech('s1', 2), speech('s2', 4)] });
    expect(hook.speak.mock.calls).toEqual([['Your plan is ready.'], ['Your plan is ready.']]);
    hook.unmount();
  });
  it('does not read history or replay an existing outcome when its text is updated', () => {
    const historical = reply('history', 2, 's1');
    const hook = mount([user(1), historical], [speech('s1', 2)]);
    hook.rerender({ messages: [user(1), { ...historical, content: 'Your corrected plan is ready.' }], tools: [speech('s1', 2)] });
    expect(hook.speak).not.toHaveBeenCalled();
    hook.unmount();
  });
});

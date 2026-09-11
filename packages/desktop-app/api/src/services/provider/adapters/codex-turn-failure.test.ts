/// <reference types="jest" />

jest.mock('./provider-read-tool-mirror', () => ({ mirrorProviderReadTool: jest.fn() }));
jest.mock('./provider-native-search-mirror', () => ({ mirrorProviderNativeSearch: jest.fn() }));

jest.mock('../../task/delegated-repair-monitor', () => ({
  recordDelegatedRepairProviderEvent: jest.fn(),
  recordDelegatedRepairQuotaFailure: jest.fn(),
}));

import { CodexAdapter } from './codex-adapter';
import type { AdapterInvocationContext } from './base-adapter';

function invocation() {
  const events: Record<string, unknown>[] = [];
  const context: AdapterInvocationContext = {
    agentId: 'existing-agent',
    sessionId: 'existing-session',
    sessionPath: '/tmp',
    toolUseDir: '/tmp',
    safeWrite: event => {
      events.push(event);
    },
    logAssistantMessage: jest.fn(),
    appendAssistantOutput: jest.fn(),
    getAssistantOutput: () => '',
    requestAbortDueToToolError: jest.fn(),
    verboseLog: jest.fn(),
    runtimeState: {},
  };
  return { adapter: new CodexAdapter(), context, events };
}

describe('Codex terminal turn failure', () => {
  it('passes failure to exit recovery instead of emitting it before retry selection', () => {
    const { adapter, context, events } = invocation();
    adapter.handleInvocationEvent(
      {
        type: 'turn.failed',
        error: { message: 'HTTP 503 upstream unavailable' },
      },
      context
    );
    expect(events).toEqual([]);
    expect(adapter.handleProcessExit(context)).toMatchObject({
      providerEvent: {
        type: 'provider_error',
        details: { error: 'HTTP 503 upstream unavailable' },
      },
    });
  });

  it.each([
    {
      type: 'item.completed',
      item: { type: 'agent_message', phase: 'final_answer', text: 'Done' },
    },
    { type: 'item.completed', item: { phase: 'final_answer', text: 'Done' } },
    {
      type: 'response_item',
      payload: {
        type: 'message',
        role: 'assistant',
        phase: 'final_answer',
        content: [{ type: 'output_text', text: 'Done' }],
      },
    },
    { type: 'event_msg', payload: { type: 'task_complete', last_agent_message: 'Done' } },
  ])('does not finalize a late final answer after a failed turn: %j', lateEvent => {
    const { adapter, context, events } = invocation();
    adapter.handleInvocationEvent({ type: 'turn.failed', error: 'upstream unavailable' }, context);
    adapter.handleInvocationEvent(lateEvent, context);
    expect(events.some(event => event.type === 'session_finalized')).toBe(false);
    expect(context.logAssistantMessage).not.toHaveBeenCalled();
    expect(adapter.handleProcessExit(context)?.assistantResponse).toBeUndefined();
  });

  it('retains a failure even when the provider omits its error payload', () => {
    const { adapter, context } = invocation();
    adapter.handleInvocationEvent({ type: 'turn.failed' }, context);
    expect(adapter.handleProcessExit(context)).toMatchObject({
      providerEvent: { type: 'provider_error' },
    });
  });

  it('keeps quota failures classified and separate from another invocation', () => {
    const { adapter, context } = invocation();
    adapter.handleInvocationEvent(
      { type: 'turn.failed', error: 'HTTP 429 quota exceeded' },
      context
    );
    expect(adapter.handleProcessExit(context)).toMatchObject({
      providerEvent: { type: 'provider_quota_exceeded' },
    });
    const next = invocation();
    expect(next.adapter.handleProcessExit(next.context)?.providerEvent).toBeUndefined();
  });
});

import { serializeCodexProtocolOutput } from '../provider-policy-rejection';
/// <reference types="jest" />

jest.mock('./provider-read-tool-mirror', () => ({ mirrorProviderReadTool: jest.fn() }));
jest.mock('./provider-native-search-mirror', () => ({ mirrorProviderNativeSearch: jest.fn() }));

jest.mock('../../task/delegated-repair-monitor', () => ({
  recordDelegatedRepairProviderEvent: jest.fn(),
  recordDelegatedRepairQuotaFailure: jest.fn(),
}));

import { CodexAdapter, redactCodexDiagnostic } from './codex-adapter';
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

describe('Codex policy rejection safety boundary', () => {
  const rejection = {
    message:
      'This content was flagged for possible cybersecurity risk. Bearer secret-token raw-private-prompt',
    status: 429,
    request_id: '12345678-1234-1234-1234-123456789abc',
    prompt: 'raw-private-prompt',
    token: 'secret-token',
  };
  it('retains a terminal sanitized refusal, even after a late transport failure', () => {
    const { adapter, context, events } = invocation();
    adapter.handleInvocationEvent({ type: 'turn.failed', error: rejection }, context);
    adapter.handleInvocationEvent(
      { type: 'turn.failed', error: 'HTTP 503 upstream unavailable' },
      context
    );
    const result = adapter.handleProcessExit(context);
    expect(result?.providerEvent).toEqual({
      type: 'provider_error',
      message:
        'The provider declined this request because it was flagged for possible cybersecurity risk. Aglit has stopped this request.',
      details: {
        policyCategory: 'cybersecurity',
        nonRetryable: true,
        request_id: rejection.request_id,
      },
    });
    expect(events).toEqual([]);
    for (const serialized of [
      JSON.stringify(result),
      JSON.stringify((context.verboseLog as jest.Mock).mock.calls),
      redactCodexDiagnostic(JSON.stringify({ type: 'turn.failed', error: rejection })),
    ]) {
      expect(serialized).not.toContain('secret-token');
      expect(serialized).not.toContain('raw-private-prompt');
      expect(serialized).not.toContain(rejection.message);
    }
  });
  it('preserves an explicit refusal from an error event before turn.failed', () => {
    const { adapter, context } = invocation();
    adapter.handleInvocationEvent({ type: 'error', message: rejection.message }, context);
    adapter.handleInvocationEvent(
      { type: 'turn.failed', error: 'HTTP 429 quota exceeded' },
      context
    );
    expect(adapter.handleProcessExit(context)?.providerEvent?.details).toEqual({
      policyCategory: 'cybersecurity',
      nonRetryable: true,
    });
  });
  it.each(['content_filter', 'safety_rejection', 'policy_violation'])(
    'sanitizes explicit %s codes',
    code => {
      const { adapter, context } = invocation();
      adapter.handleInvocationEvent(
        { type: 'turn.failed', error: { code, message: 'secret-token raw-private-prompt' } },
        context
      );
      const result = adapter.handleProcessExit(context);
      expect(result?.providerEvent?.details?.nonRetryable).toBe(true);
      expect(JSON.stringify(result)).not.toContain('secret-token');
      expect(JSON.stringify(result)).not.toContain('raw-private-prompt');
    }
  );
});

describe('Codex rejection diagnostics and protocol output', () => {
  const error =
    'This content was flagged for possible cybersecurity risk. Bearer secret-token raw-private-prompt';
  it('does not persist fragments of a rejection in provider diagnostics', () => {
    const { adapter, context } = invocation();
    const writes: string[] = [];
    context.runtimeState.providerLogStream = { write: (chunk: string) => writes.push(chunk) };
    const line = JSON.stringify({ type: 'turn.failed', error }) + '\n';
    const split = line.indexOf('cybersecurity') + 4;
    for (const chunk of [line.slice(0, split), line.slice(split)]) {
      adapter.handleStdoutChunk({ raw: chunk, stripped: chunk }, context);
    }
    for (const chunk of [error.slice(0, 30), error.slice(30) + '\n']) {
      adapter.handleStderrChunk({ raw: chunk, stripped: chunk }, context);
    }
    adapter.handleProcessExit(context);
    expect(writes.join('')).toContain('policyCategory');
    expect(writes.join('')).not.toContain('secret-token');
    expect(writes.join('')).not.toContain('raw-private-prompt');
    expect(writes.join('')).not.toContain(error);
  });
  it('streams only a normalized refusal after native JSON framing', () => {
    const output = serializeCodexProtocolOutput({
      type: 'turn.failed',
      error: {
        message: error,
        prompt: 'raw-private-prompt',
        token: 'secret-token',
        status: 503,
      },
    });
    expect(JSON.parse(output!)).toMatchObject({
      type: 'provider_error',
      details: {
        policyCategory: 'cybersecurity',
        nonRetryable: true,
      },
    });
    expect(output).not.toContain('secret-token');
    expect(output).not.toContain('raw-private-prompt');
    expect(output).not.toContain('all available routed providers');
    expect(serializeCodexProtocolOutput({ type: 'turn.failed', error: 'HTTP 503' })).toBeNull();
    expect(serializeCodexProtocolOutput({ type: 'turn.started' })).toBe(
      '{"type":"turn.started"}\n'
    );
  });
});

it('preserves a code-only native policy error and a top-level correlation ID', () => {
  const { adapter, context } = invocation();
  adapter.handleInvocationEvent(
    { type: 'error', code: 'policy_violation', request_id: '12345678-1234-1234-1234-123456789abc' },
    context
  );
  expect(adapter.handleProcessExit(context)?.providerEvent?.details).toEqual({
    policyCategory: 'policy',
    nonRetryable: true,
    request_id: '12345678-1234-1234-1234-123456789abc',
  });
});

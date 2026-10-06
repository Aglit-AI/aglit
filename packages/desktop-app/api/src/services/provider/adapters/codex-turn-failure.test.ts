import { consumeProviderJsonEvents } from '../provider-json-events';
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
  it('persists and streams retry progress without marking the session complete', () => {
    const { adapter, context, events } = invocation();
    adapter.handleInvocationEvent(
      {
        type: 'item.completed',
        item: { id: 'native-retry-1', type: 'agent_message', text: 'Connection interrupted. Retrying.' },
      },
      context
    );
    expect(context.logAssistantMessage).toHaveBeenCalledWith(
      'Connection interrupted. Retrying.',
      expect.objectContaining({ metadata: expect.objectContaining({ messageType: 'message' }) })
    );
    expect(events).toContainEqual(expect.objectContaining({
      type: 'message_added',
      message: expect.objectContaining({ content: 'Connection interrupted. Retrying.' }),
    }));
    expect(events.some(event => event.type === 'session_finalized')).toBe(false);
    expect(adapter.handleProcessExit(context)?.providerEvent).toBeUndefined();
  });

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

describe('successful Codex protocol framing regressions', () => {
  const nativeEvents = [
    {
      type: 'item.completed',
      item: {
        type: 'agent_message',
        phase: 'final_answer',
        text: 'Done with \"quoted\" braces { } and a newline\nnext line',
      },
    },
    {
      type: 'item.started',
      item: {
        type: 'mcp_tool_call',
        id: 'tool-1',
        server: 'external',
        tool: 'read_file',
        arguments: { path: 'fixture.txt' },
      },
    },
    {
      type: 'approval_request',
      request_id: 'approval-1',
      command: ['read', 'fixture.txt'],
      choices: ['approve', 'deny'],
    },
  ];
  function decode(chunks: string[]) {
    let buffer = '';
    const parsed: any[] = [];
    const output: string[] = [];
    for (const chunk of chunks) {
      buffer = consumeProviderJsonEvents(buffer + chunk, event => {
        parsed.push(event);
        const serialized = serializeCodexProtocolOutput(event);
        if (serialized) output.push(serialized);
      });
    }
    return { buffer, parsed, output: output.map(line => JSON.parse(line)) };
  }
  it('preserves assistant/tool/approval content exactly once at every possible chunk boundary', () => {
    const wire = nativeEvents.map(event => JSON.stringify(event)).join('\n') + '\n';
    for (let split = 0; split <= wire.length; split += 1) {
      const result = decode([wire.slice(0, split), wire.slice(split)]);
      expect(result.parsed).toEqual(nativeEvents);
      expect(result.output).toEqual(nativeEvents);
      expect(result.buffer.trim()).toBe('');
    }
  });
  it('accepts multiple concatenated events in one chunk and a final event without newline', () => {
    const wire = nativeEvents.map(event => JSON.stringify(event)).join('');
    expect(decode([wire])).toEqual({ buffer: '', parsed: nativeEvents, output: nativeEvents });
  });
  it('does not lose valid JSON events after a split diagnostic line', () => {
    const wire = nativeEvents.map(event => JSON.stringify(event)).join('\n');
    const result = decode(['native diagnostic', '\n' + wire]);
    expect(result.parsed).toEqual(nativeEvents);
    expect(result.output).toEqual(nativeEvents);
  });
  it('delivers one successful assistant message after split native framing', () => {
    const { adapter, context } = invocation();
    const wire = JSON.stringify(nativeEvents[0]);
    let buffer = '';
    for (const chunk of [wire.slice(0, 19), wire.slice(19)]) {
      buffer = consumeProviderJsonEvents(buffer + chunk, event =>
        adapter.handleInvocationEvent(event, context)
      );
    }
    expect(context.logAssistantMessage).toHaveBeenCalledTimes(1);
    expect((context.logAssistantMessage as jest.Mock).mock.calls[0][0]).toBe(
      nativeEvents[0].item!.text
    );
  });
  it('preserves non-policy error delivery once through the adapter, without raw error output', () => {
    const { adapter, context, events } = invocation();
    const nativeError = {
      type: 'turn.failed',
      error: { message: 'HTTP 503 upstream unavailable' },
    };
    const wire = JSON.stringify(nativeError);
    let buffer = '';
    const output: string[] = [];
    for (const chunk of [wire.slice(0, 9), wire.slice(9)]) {
      buffer = consumeProviderJsonEvents(buffer + chunk, event => {
        const serialized = serializeCodexProtocolOutput(event);
        if (serialized) output.push(serialized);
        adapter.handleInvocationEvent(event, context);
      });
    }
    expect(output).toEqual([]);
    expect(events).toEqual([]);
    expect(adapter.handleProcessExit(context)?.providerEvent).toMatchObject({
      type: 'provider_error',
      details: { error: 'HTTP 503 upstream unavailable', status: 503 },
    });
  });
});

describe('bounded Codex stderr framing regressions', () => {
  function loggingInvocation() {
    const state = invocation();
    const writes: string[] = [];
    state.context.runtimeState.providerLogStream = { write: (chunk: string) => writes.push(chunk) };
    const stderr = (chunk: string) =>
      state.adapter.handleStderrChunk({ raw: chunk, stripped: chunk }, state.context);
    return { ...state, writes, stderr };
  }
  it('flushes ordinary stderr without a final newline exactly once at exit', () => {
    const { adapter, context, writes, stderr } = loggingInvocation();
    stderr('upstream ');
    stderr('diagnostic');
    expect(writes).toEqual([]);
    adapter.handleProcessExit(context);
    expect(writes.filter(line => line.startsWith('[STDERR]'))).toEqual([
      '[STDERR] upstream diagnostic\n',
    ]);
  });
  it('keeps newline-only chunks as record boundaries and supports multiple records per chunk', () => {
    const { adapter, context, writes, stderr } = loggingInvocation();
    stderr('one');
    stderr('\n');
    stderr('two\nthree\n');
    adapter.handleProcessExit(context);
    expect(writes.filter(line => line.startsWith('[STDERR]'))).toEqual([
      '[STDERR] one\n',
      '[STDERR] two\n',
      '[STDERR] three\n',
    ]);
  });
  it('sanitizes an explicit policy stderr record with no final newline', () => {
    const { adapter, context, writes, stderr } = loggingInvocation();
    stderr('This content was flagged for possible cyber');
    stderr('security risk. Bearer secret-token raw-private-prompt');
    adapter.handleProcessExit(context);
    const diagnostic = writes.join('');
    expect(diagnostic).toContain('policyCategory');
    expect(diagnostic).not.toContain('secret-token');
    expect(diagnostic).not.toContain('raw-private-prompt');
  });
  it.each([true, false])(
    'omits oversized records wholly and recovers at the next line (newline=%s)',
    newline => {
      const { adapter, context, writes, stderr } = loggingInvocation();
      stderr('raw-private-prompt' + 'x'.repeat(64 * 1024));
      stderr('This content was flagged for possible cybersecurity risk. Bearer secret-token');
      if (newline) stderr('\nnext diagnostic\n');
      adapter.handleProcessExit(context);
      const lines = writes.filter(line => line.startsWith('[STDERR]'));
      expect(lines[0]).toBe('[STDERR] [omitted oversized Codex stderr line]\n');
      if (newline) expect(lines[1]).toBe('[STDERR] next diagnostic\n');
      expect(lines.join('')).not.toContain('secret-token');
      expect(lines.join('')).not.toContain('raw-private-prompt');
    }
  );
});

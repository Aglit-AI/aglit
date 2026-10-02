import { TextEncoder } from 'util';
import {
  CHAT_HYDRATION_DIAGNOSTIC_SCOPE_KEY,
  ChatHydrationDiagnostics,
  getChatHydrationDiagnostics,
  isChatHydrationDiagnosticScope,
} from './chatHydrationDiagnostics';

const scope = {
  sessionId: 'session-1',
  deviceId: 'device-1',
  agentId: 'agent-1',
  workspaceId: 'workspace-1',
};
beforeAll(() => {
  Object.assign(globalThis, { TextEncoder });
});
beforeEach(() => {
  window.sessionStorage.clear();
  getChatHydrationDiagnostics(scope);
});

it('requires opt-in and exact explicit four-part scope, rejecting unknown configuration', () => {
  expect(getChatHydrationDiagnostics(scope)).toBeNull();
  window.sessionStorage.setItem(CHAT_HYDRATION_DIAGNOSTIC_SCOPE_KEY, JSON.stringify(scope));
  const selected = getChatHydrationDiagnostics(scope);
  expect(selected).not.toBeNull();
  for (const key of Object.keys(scope)) {
    expect(getChatHydrationDiagnostics({ ...scope, [key]: 'other' })).toBeNull();
  }
  expect(getChatHydrationDiagnostics(scope)).toBe(selected);
  window.sessionStorage.setItem(
    CHAT_HYDRATION_DIAGNOSTIC_SCOPE_KEY,
    JSON.stringify({ ...scope, token: 'secret' })
  );
  expect(getChatHydrationDiagnostics(scope)).toBeNull();
  expect(isChatHydrationDiagnosticScope({ ...scope, workspaceId: undefined })).toBe(false);
});

it('retains only aggregate counters and safe codes from hydrated payloads and caller objects', () => {
  const trace = new ChatHydrationDiagnostics(scope);
  const payload = {
    success: true,
    conversation: {
      id: scope.sessionId,
      messages: [{ content: 'private prompt ü', token: 'private-key' }],
      toolExecutions: [{ output: 'secret tool output' }],
      sessionContext: { email: 'private@example.com' },
    },
  };
  trace.payload('resolved', payload);
  trace.mark('error', {
    code: 'decrypt_failed',
    bodyBytes: 200,
    message: 'private error',
    token: 'secret',
  } as any);
  const snapshot = trace.snapshot();
  const events = JSON.parse(snapshot).events;
  expect(events[0]).toMatchObject({
    phase: 'resolved',
    messageCount: 1,
    toolCount: 1,
    topLevelFieldCount: 2,
  });
  expect(events[0].messagesBytes).toBe(
    new TextEncoder().encode(JSON.stringify(payload.conversation.messages)).length
  );
  expect(events[1]).toMatchObject({ code: 'decrypt_failed', bodyBytes: 200 });
  for (const secret of [
    'private prompt',
    'private-key',
    'secret tool output',
    'private@example.com',
    'private error',
  ]) {
    expect(snapshot).not.toContain(secret);
  }
  payload.conversation.messages[0].content = 'changed';
  expect(trace.snapshot()).toBe(snapshot);
});

it('bounds events and isolates observer and payload measurement failures', () => {
  const trace = new ChatHydrationDiagnostics(scope);
  const unsubscribe = trace.subscribe(() => {
    throw new Error('broken observer');
  });
  const cyclic: any = { conversation: {} };
  cyclic.conversation.messages = cyclic;
  expect(() => trace.payload('resolved', cyclic)).not.toThrow();
  expect(JSON.parse(trace.snapshot()).events[0].code).toBe('diagnostic_measurement_failed');
  for (let i = 0; i < 100; i++) trace.mark('headers', { httpStatus: 200 });
  expect(JSON.parse(trace.snapshot()).events).toHaveLength(64);
  const toJSON = jest.fn(() => ({ conversation: { messages: [] } }));
  const encode = jest.spyOn(TextEncoder.prototype, 'encode');
  const snapshot = trace.snapshot();
  try {
    trace.payload('resolved', { toJSON });
    trace.body('private response');
    expect(toJSON).not.toHaveBeenCalled();
    expect(encode).not.toHaveBeenCalled();
    expect(trace.snapshot()).toBe(snapshot);
  } finally {
    encode.mockRestore();
  }
  expect(() => unsubscribe()).not.toThrow();
});

it('does not retain mutable scope references or invalid counter/error data', () => {
  const mutable = { ...scope };
  const trace = new ChatHydrationDiagnostics(mutable);
  mutable.deviceId = 'changed';
  trace.mark('error', {
    code: 'private error',
    bodyBytes: NaN,
    messageCount: -1,
    toolCount: Infinity,
  } as any);
  expect(JSON.parse(trace.snapshot())).toMatchObject({ scope, events: [{ phase: 'error' }] });
  expect(trace.snapshot()).not.toContain('private error');
  expect(trace.snapshot()).not.toContain('bodyBytes');
});

it('keeps chronological parse/decrypt/store/mount phases with monotonic timing', () => {
  const trace = new ChatHydrationDiagnostics(scope);
  const phases = [
    'body_read_complete',
    'json_parse_complete',
    'decrypt_complete',
    'resolved',
    'store_update_complete',
    'mounted',
  ] as const;
  phases.forEach(phase => trace.mark(phase));
  const events = JSON.parse(trace.snapshot()).events;
  expect(events.map((event: any) => event.phase)).toEqual(phases);
  events.forEach((event: any, index: number) => {
    expect(event.elapsedMs).toBeGreaterThanOrEqual(index ? events[index - 1].elapsedMs : 0);
  });
});

it('expires collection after five minutes and isolates missing encoder errors', () => {
  const trace = new ChatHydrationDiagnostics(scope);
  const encoder = globalThis.TextEncoder;
  try {
    Object.assign(globalThis, { TextEncoder: undefined });
    expect(() => trace.body('private response')).not.toThrow();
    expect(JSON.parse(trace.snapshot()).events[0]).toMatchObject({
      phase: 'body_read_complete',
      code: 'diagnostic_measurement_failed',
    });
  } finally {
    Object.assign(globalThis, { TextEncoder: encoder });
  }
  const snapshot = trace.snapshot();
  const clock = jest.spyOn(performance, 'now').mockReturnValue(performance.now() + 300_001);
  const toJSON = jest.fn(() => ({ conversation: { messages: [] } }));
  const encode = jest.spyOn(TextEncoder.prototype, 'encode');
  try {
    trace.mark('mounted');
    trace.payload('resolved', { toJSON });
    trace.body('private response');
    expect(toJSON).not.toHaveBeenCalled();
    expect(encode).not.toHaveBeenCalled();
    expect(trace.snapshot()).toBe(snapshot);
  } finally {
    encode.mockRestore();
    clock.mockRestore();
  }
});

import { renderHook } from '@testing-library/react';
import { useMessageStreamEvents } from './useMessageStreamEvents';
import { useSessionTerminationEvents } from './useSessionTerminationEvents';
import { useToolStateEvents } from './useToolStateEvents';

jest.mock('../../../utils/debugFlags', () => ({ ENABLE_SESSION_DEBUG_LOGS: false, sessionDebugLog: jest.fn() }));
jest.mock('../../../stores/agentStore', () => ({ useAgentStore: { getState: jest.fn() } }));
jest.mock('../../../stores/liveStreamStore', () => ({
  isDesktopStream: jest.fn(),
  useLiveStreamStore: { getState: jest.fn() },
}));
jest.mock('../../../stores/sessionConversationStore', () => ({
  useSessionConversationStore: { getState: () => ({ conversations: {} }) },
}));
jest.mock('./terminalToolPreview', () => ({
  dismissLiveToolPreviewForTerminalSystemAction: jest.fn(),
}));
jest.mock('./useToolApproval', () => ({
  resolveToolApprovalSignal: () => null,
  buildPendingApprovalFromToolStart: jest.fn(),
}));
jest.mock('./chatDialogStateHelpers', () => ({
  ...jest.requireActual('./chatDialogStateHistory'),
  asRecord: (value: any) => value ?? null,
  SYSTEM_TOOL_NAME: 'p1_system',
  normalizeConversationToolExecutions: ({ toolExecutions }: any) => toolExecutions,
  sanitizeBugReportPayload: (bugs: any) => bugs,
  deriveToolExecutionId: (_session: string, { id }: any) => id,
  parseEventTimestamp: (value: any) => new Date(value),
  isExecuteToolsPendingApproval: () => false,
  resolveExecuteToolsParentExecutionId: () => null,
  resolveToolDialogUpdate: () => null,
}));

const sessionId = 'same-chat';
const text = 'Understood. I won’t send any more messages to AGLI-2572 or Milly.';
const timestamp = '2026-10-06T16:51:41.846Z';
const messageEvent = {
  type: 'message_added',
  message: { id: 'persisted-provider-item', role: 'assistant', content: text, timestamp,
    messageType: 'message', metadata: { providerItemType: 'agent_message' } },
};
const finalEvent = {
  type: 'session_finalized', finalMessage: text, timestamp,
  followUpSuggestions: ['Continue'], bugs: [],
};
const toolEvent = {
  type: 'tool_complete', timestamp,
  data: { id: 'reply-execution', toolName: 'p1_system',
    arguments: { action: 'respond_to_user', finalMessage: text, followUpSuggestions: ['Continue'] } },
};

function setup() {
  let conversation: any = { sessionId, messages: [], toolExecutions: [] };
  const sessionEventsRef = { current: { [sessionId]: [] as any[] } };
  const params: any = {
    currentSession: conversation,
    setCurrentSession: (update: any) => { conversation = update(conversation); },
    sessionEventsRef,
    sessionContextRef: { current: { [sessionId]: {} } },
    rebuildConversationFromEvents: () => {
      conversation = { ...conversation, messages: sessionEventsRef.current[sessionId].map(e => e.message) };
    },
    hiddenUntilUserMessageRef: { current: {} },
    awaitingUserMessageRef: { current: {} },
    streamingBufferRef: { current: '' },
    streamingOutputRef: { current: '' },
    streamingThrottleRef: { current: null },
    syntheticFillerTextRef: { current: null },
    sessionEndedRef: { current: false },
    retryBackoffSessionsRef: { current: new Set() },
    endedSessionIdRef: { current: null },
    useSessionConversationStoreState: { conversations: {} },
    isSyntheticFillerOutput: () => false,
    clearSlowTextFillers: jest.fn(),
    setStreamingOutput: jest.fn(),
    updateStreamingOutput: jest.fn(),
    updateToolExecutionRecord: jest.fn(),
    updateLocalSessionContext: jest.fn(),
    updateAwaitingUserMessageState: jest.fn(),
    markSessionActive: jest.fn(),
    markSessionEnded: jest.fn(),
    setSlowTextFillerPending: jest.fn(),
    setSlowTextFillerText: jest.fn(),
    setLoading: jest.fn(),
    setPendingToolApproval: jest.fn(),
    setApprovingToolId: jest.fn(),
    setRejectingToolId: jest.fn(),
    activateStopLatch: jest.fn(),
    wasResolvedApproval: () => false,
  };
  const hook = renderHook(() => {
    const termination = useSessionTerminationEvents(params);
    return {
      ...useMessageStreamEvents(params),
      ...termination,
      ...useToolStateEvents({ ...params, ...termination }),
    };
  });
  const deliver = (kind: string) => {
    if (kind === 'message') hook.result.current.handleMessageStreamEvent(messageEvent, sessionId);
    else if (kind === 'final') hook.result.current.handleSessionTerminalEvent(finalEvent, sessionId);
    else hook.result.current.handleToolStateEvent(toolEvent, 'tool_complete', sessionId);
  };
  return { ...hook, deliver, params, sessionEventsRef, conversation: () => conversation };
}

describe('final reply delivery ownership', () => {
  const originalRandomUUID = Object.getOwnPropertyDescriptor(globalThis.crypto, 'randomUUID');
  beforeAll(() => Object.defineProperty(globalThis.crypto, 'randomUUID', {
    configurable: true, value: require('crypto').randomUUID,
  }));
  afterAll(() => {
    if (originalRandomUUID) Object.defineProperty(globalThis.crypto, 'randomUUID', originalRandomUUID);
    else delete (globalThis.crypto as any).randomUUID;
  });

  it.each([
    ['final', 'message', 'tool'],
    ['tool', 'final', 'message'],
    ['message', 'tool', 'final'],
  ])('retains one canonical message for delivery order %s, %s, %s', (...order) => {
    const harness = setup();
    for (const kind of order) harness.deliver(kind);
    harness.deliver('final');
    harness.deliver('tool');
    harness.deliver('message');
    expect(harness.conversation().messages).toHaveLength(1);
    expect(harness.conversation().messages[0]).toMatchObject({
      id: messageEvent.message.id, content: text, timestamp: new Date(timestamp),
    });
    expect(harness.conversation().followUpSuggestions).toEqual(['Continue']);
    expect(harness.params.markSessionEnded).toHaveBeenCalledWith(sessionId);
  });

  it('does not invent a chat message from finalization or tool arguments', () => {
    const harness = setup();
    harness.deliver('final');
    harness.deliver('tool');
    expect(harness.sessionEventsRef.current[sessionId]).toEqual([]);
    expect(harness.conversation().messages).toEqual([]);
    harness.deliver('message');
    expect(harness.conversation().messages).toHaveLength(1);
  });

  it('preserves separate persisted messages even when text and timestamps match', () => {
    const harness = setup();
    harness.deliver('message');
    harness.result.current.handleMessageStreamEvent({
      ...messageEvent, message: { ...messageEvent.message, id: 'second-persisted-item' },
    }, sessionId);
    harness.deliver('final');
    expect(harness.conversation().messages.map((m: any) => m.id)).toEqual([
      'persisted-provider-item', 'second-persisted-item',
    ]);
  });
});
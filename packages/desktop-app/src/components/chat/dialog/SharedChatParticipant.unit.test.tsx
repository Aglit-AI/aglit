import { act, render } from '@testing-library/react';
import { SharedChatParticipant } from './SharedChatParticipant';

const mockGetChat = jest.fn();
const mockRelease = jest.fn();
const mockRetain = jest.fn((..._args: unknown[]) => mockRelease);
let mockEvents: any[] = [];
let mockListener: ((id: string) => void) | undefined;
jest.mock('../../../api/runtime-api', () => ({
  getRuntimeAPI: () => ({ getChat: (...args: unknown[]) => mockGetChat(...args) }),
}));
jest.mock('../../../utils/debugFlags', () => ({
  ENABLE_SESSION_DEBUG_LOGS: false, ENABLE_TOOL_APPROVAL_DEBUG_LOGS: false,
  sessionDebugLog: () => {}, providerAuthDebugLog: () => {},
}));
jest.mock('../../../hooks/internal/sessionEventsManager', () => ({
  sessionEventsManager: {
    getEventCursor: () => mockEvents.length,
    getSessionEvents: () => mockEvents,
    subscribe: (listener: (id: string) => void) => {
      mockListener = listener;
      return () => { mockListener = undefined; };
    },
    subscribeToConnectionState: () => () => {},
    retainSession: (...args: unknown[]) => mockRetain(...args),
    subscribeToSession: () => Promise.resolve(),
  },
}));
jest.mock('./useLiveStreamEnvelopeEvents', () => ({
  useLiveStreamEnvelopeEvents: () => ({ handleLiveStreamEnvelopeEvent: () => false }),
}));

const participant = {
  sessionId: 'employee-session', agentId: 'employee', deviceId: 'employee-device',
  displayName: 'Agle', desktopLabel: 'Agle’s Mac', isActive: false,
};
const history = () => ({ conversation: {
  id: participant.sessionId, agentId: participant.agentId, agentName: 'Agle',
  title: 'Review requested change', startTime: new Date(0), messages: [], toolExecutions: [],
} });
const emit = async (event: any) => act(async () => {
  mockEvents.push(event);
  mockListener?.(participant.sessionId);
});

describe('SharedChatParticipant normal event observation', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    mockEvents = [];
    mockListener = undefined;
    mockGetChat.mockReset().mockResolvedValue(history());
    mockRetain.mockClear();
    mockRelease.mockClear();
  });
  afterEach(() => { jest.useRealTimers(); });

  it('reads the original scope, reduces native messages, and releases its subscription', async () => {
    const onChange = jest.fn();
    const view = render(<SharedChatParticipant participant={participant} workspaceId="workspace" onChange={onChange} />);
    await act(async () => {});
    expect(mockGetChat).toHaveBeenCalledWith('employee-session', 'employee', expect.any(Object), 'workspace', 'employee-device');
    expect(mockRetain).toHaveBeenCalledWith('employee-session', 'employee', { workspaceId: 'workspace', deviceId: 'employee-device' });
    await emit({ type: 'message_added', message: {
      id: 'speech', role: 'assistant', content: 'I have reproduced it.',
      messageType: 'speech', timestamp: new Date(1000).toISOString(),
    } });
    expect(onChange.mock.calls.at(-1)?.[0].conversation.messages).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'speech', content: 'I have reproduced it.' }),
    ]));
    view.unmount();
    expect(mockRelease).toHaveBeenCalledTimes(1);
    await act(async () => { jest.advanceTimersByTime(5000); });
    expect(mockGetChat).toHaveBeenCalledTimes(1);
  });

  it('does not poll history for each streamed text chunk', async () => {
    const onChange = jest.fn();
    const view = render(<SharedChatParticipant participant={participant} workspaceId="workspace" onChange={onChange} />);
    await act(async () => {});
    await emit({ type: 'text_delta', delta: 'Checking ' });
    await emit({ type: 'text_delta', delta: 'the result.' });
    await act(async () => { jest.advanceTimersByTime(2000); });
    expect(mockGetChat).toHaveBeenCalledTimes(1);
    expect(onChange.mock.calls.at(-1)?.[0].conversation.messages).toEqual(expect.arrayContaining([
      expect.objectContaining({ content: 'Checking the result.' }),
    ]));
    view.unmount();
  });

  it('preserves a completed tool result when lightweight history refreshes', async () => {
    const initial = history();
    const tool = {
      id: 'task-read', toolName: 'p1_task', timestamp: new Date(1000),
      result: { _meta: { result: { task: { name: 'Review requested change' } } } },
    };
    mockGetChat.mockResolvedValueOnce({ conversation: {
      ...initial.conversation, toolExecutions: [tool],
    } }).mockResolvedValue({ conversation: {
      ...initial.conversation,
      toolExecutions: [{ ...tool, result: undefined }],
    } });
    const onChange = jest.fn();
    const view = render(<SharedChatParticipant participant={participant} workspaceId="workspace" onChange={onChange} />);
    await act(async () => {});
    await emit({ type: 'session_update' });
    await act(async () => { jest.advanceTimersByTime(2000); });
    expect(mockGetChat).toHaveBeenCalledTimes(2);
    expect(onChange.mock.calls.at(-1)?.[0].conversation.toolExecutions).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: tool.id, result: tool.result })])
    );
    view.unmount();
  });
});

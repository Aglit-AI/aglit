/** @jest-environment jsdom */
import React from 'react';

import { act, fireEvent, render, screen } from '@testing-library/react';

// Mount the production page and its real editor; only service/store boundaries and
// unrelated streams/dialogs are stubbed. This is component order evidence, not a
// live route/bootstrap latency measurement for the parent request.
const noop = jest.fn();
const agent: any = { id: 'root-agent', name: 'Miki', displayName: 'Miki', examplePhrases: [] };
const workspace: any = {
  id: 'default',
  name: 'Default',
  slug: 'default',
  primaryAssistantName: 'Miki',
  primaryAssistantAgentId: 'root-agent',
  agents: [],
  defaultStreams: [],
};
const state: any = {
  agents: [agent],
  configs: {},
  agentConfigs: {},
  refreshAgents: noop,
  getAgentConfig: () => agent,
  setCurrentView: noop,
  currentView: 'new-chat',
  isDemoComputer: false,
  activeContext: null,
  workspaceId: null,
  deviceId: null,
  authReady: true,
  view: 'new-chat',
  sessionId: null,
  agentId: null,
  sessionInitAgentId: null,
  replaceRoute: noop,
  pushRoute: noop,
  attachments: {},
  conversations: {},
  activeSessions: {},
  sessions: {},
  liveStreams: {},
  streams: {},
  focusedStreamId: null,
  setFocusedStreamId: noop,
  context: null,
  selectedStreamIds: {},
  setSelectedStream: noop,
  loadRecentConversations: noop,
  markSessionEnded: noop,
  remoteHeaderDevices: [],
  remoteHeaderSelectedDeviceId: null,
  remoteRuntimeAuthReady: true,
  request: null,
  clearRequest: noop,
  openChat: noop,
  historyBySession: {},
  pendingLaunches: {},
  miniChats: [],
  activeMiniChatId: null,
  getConversation: () => null,
  getActivityState: () => ({ isRunActive: false }),
  getPendingAttachments: () => [],
  clearPendingAttachment: noop,
  addPendingAttachments: noop,
  removePendingAttachment: noop,
  appendMessage: noop,
  updateSessionMetadata: noop,
  getSessionHistory: () => [],
  getQueue: () => [],
  getPendingLaunch: () => null,
  setPendingLaunch: noop,
  clearLaunch: noop,
  peekLaunch: () => null,
};
const storeListeners = new Set<() => void>();
const subscribeStore = (listener: () => void) => {
  storeListeners.add(listener);
  return () => storeListeners.delete(listener);
};
let storeVersion = 0;
const notifyStore = () => {
  storeVersion += 1;
  storeListeners.forEach(listener => listener());
};
const store = Object.assign(
  (select: any) => {
    React.useSyncExternalStore(subscribeStore, () => storeVersion);
    return select(state);
  },
  {
    getState: () => state,
    subscribe: () => noop,
    setState: noop,
  }
);
for (const [path, name] of [
  ['agentStore', 'useAgentStore'],
  ['agentConfigStore', 'useAgentConfigStore'],
  ['pageStore', 'usePageStore'],
  ['providerSettingsStore', 'useProviderSettingsStore'],
  ['remoteResolvedContextStore', 'useRemoteResolvedContextStore'],
  ['remoteScopeStore', 'useRemoteScopeStore'],
  ['remoteRouteStore', 'useRemoteRouteStore'],
  ['sessionConversationStore', 'useSessionConversationStore'],
  ['sessionHistoryStore', 'useSessionHistoryStore'],
  ['sessionStreamingStore', 'useSessionStreamingStore'],
  ['remoteBootstrapStore', 'useRemoteBootstrapStore'],
  ['remoteNewChatLaunchStore', 'useRemoteNewChatLaunchStore'],
  ['liveStreamStore', 'useLiveStreamStore'],
  ['focusedLiveStreamStore', 'useFocusedLiveStreamStore'],
  ['taskChatReturnStore', 'useTaskChatReturnStore'],
  ['webChatDockStore', 'useWebChatDockStore'],
]) {
  jest.doMock('../stores/' + path, () => ({
    [name]: store,
    resolveTaskChatReturn: () => null,
    resolveMiniChatTitle: () => 'New chat',
  }));
}
jest.doMock('../stores/attachmentStore', () => ({
  useAttachmentStore: store,
  normalizePendingAttachments: () => [],
}));
jest.doMock('../hooks/useToast', () => ({ useToast: () => ({ error: noop }) }));
jest.doMock('../hooks/useRemoteWorkspaceSelection', () => ({
  useRemoteWorkspaceSelection: () => ({
    references: [],
    selectedWorkspace: workspace,
    headerWorkspaces: [],
    refreshing: false,
    refreshWorkspaces: noop,
    setSelectedWorkspaceId: noop,
    isRemoteScopedPage: Boolean(state.deviceId),
  }),
}));
jest.doMock('../hooks/useWorkspace', () => ({
  useWorkspace: () => ({ workspaces: [], refreshWorkspaces: noop, refreshing: false }),
}));
jest.doMock('../hooks/useWorkspaceReferenceResources', () => ({
  useWorkspaceReferenceResources: () => ({
    agents: [],
    tasks: [],
    tools: [],
    streams: [],
    loading: false,
  }),
}));
jest.doMock('../hooks/useTasks', () => ({
  useTasks: () => ({ tasks: [], refreshTasks: noop, loading: false }),
}));
jest.doMock('../hooks/useTaskEmployeeDirectory', () => ({
  useTaskEmployeeDirectory: () => ({ employees: [], devices: [], loading: false }),
}));
jest.doMock('../hooks/useActiveSessionsStream', () => ({ useActiveSessionsStream: () => ({}) }));
jest.doMock('../hooks/useDocumentVisibility', () => ({ useDocumentVisibility: () => true }));
jest.doMock('../hooks/useRemoteAppBootstrap', () => ({
  isSelectedDeviceUnavailableError: () => false,
}));
jest.doMock('../components/chat/dialog/useLiveStreams', () => ({
  useLiveStreams: () => ({
    liveStreams: {},
    displayedLiveStreams: [],
    sessionLiveStreams: [],
    clearLiveStream: noop,
    clearLiveStreams: noop,
    hydrateSessionLiveStreams: noop,
  }),
}));
jest.doMock('../components/chat/live-stream/useAssignedStreamDevices', () => ({
  useDeviceDesktopAgentId: () => null,
  useAssignedStreamDevices: () => ({
    participants: [],
    selectedParticipant: null,
    selectParticipant: noop,
  }),
}));
for (const path of [
  '../components/aglit/RemoteWorkspaceDeviceSelector',
  '../components/aglit/RemoteWorkspaceHeader',
  '../components/aglit/RemoteWorkspaceLoadingState',
  '../components/chat/live-stream/CollapsedStreamPreview',
  '../components/chat/live-stream/LiveStreamWindow',
  '../components/RecentConversationsPanel',
  '../components/chat/dialog/ChatDialog',
  '../components/chat/shared/TodoListDialog',
  './RemoteChatPage',
]) {
  jest.doMock(
    path,
    () => new Proxy({}, { get: (_target, key) => (key === '__esModule' ? false : () => null) })
  );
}
jest.doMock('../components/chat/live-stream/webRtcLiveStreamState', () => ({
  getWebRtcLiveStreamKey: () => '',
  requestWebRtcRetryForStream: noop,
}));
jest.doMock(
  '../generated/tool-client',
  () =>
    new Proxy(
      {},
      {
        get: () => new Proxy({}, { get: () => jest.fn(async () => ({ success: true })) }),
      }
    )
);
jest.doMock('../config/app-execution-context', () => ({ isElectronDesktopContext: () => false }));
jest.doMock('../utils/mobileEmbed', () => ({
  detectMobileEmbed: () => false,
  hasMobileRemoteAuthMaterial: () => false,
  persistMobileComposerDraftToNative: noop,
  requestMobileComposerDraftFromNative: jest.fn(async () => null),
}));
jest.doMock('../utils/remoteScopedNavigation', () => ({
  isRemoteScopedLocation: () => false,
  readPreferredRemoteChatSurface: () => 'text',
  navigateToRemoteScopedChatSession: noop,
  setPreferredRemoteChatSurface: noop,
  setPreferredRemoteChatDesktopSnapshot: noop,
}));
jest.doMock('../utils/sessionStreaming', () => ({ markOptimisticRemoteSessionActive: noop }));
jest.doMock('../utils/configuredExamplePhrases', () =>
  jest.requireActual('../../../types/src/example-phrase-filterer')
);
jest.doMock('../api/desktop-api', () => ({ typedApi: { call: jest.fn(async () => ({})) } }));
const initSession = jest.fn();
jest.doMock('../api/runtime-api', () => ({
  runtimeAPI: {
    initSession,
    getContext: () => 'desktop',
    sendMessage: jest.fn(async () => ({ success: true })),
    getChat: jest.fn(async () => ({ success: true })),
  },
}));
jest.doMock('../hooks/useAudioRecorder', () => ({
  useAudioRecorder: () => ({
    recordingState: 'idle',
    audioLevel: 0,
    error: null,
    startRecording: noop,
    cancelRecording: noop,
    disconnectWebSocket: noop,
  }),
}));
for (const path of [
  '../components/chat/shared/ChatAttachmentControls',
  '../components/chat/new-chat/NewChatAttachmentChip',
]) {
  jest.doMock(
    path,
    () => new Proxy({}, { get: (_target, key) => (key === '__esModule' ? false : () => null) })
  );
}
jest.doMock('../components/chat/voice/VoiceWaveButton', () => ({
  VoiceWaveButton: ({ disabled, label }: any) => <button disabled={disabled}>{label}</button>,
}));
jest.doMock('@/config/api', () => ({
  getRemoteDeviceId: () => null,
  getRemoteSessionClientId: () => null,
  getRemoteSessionId: () => null,
  getRemoteSessionToken: () => null,
  getPublicChatAuthSessionId: () => null,
  isRemoteAccessAuthReady: () => true,
  setRemoteUserEmail: noop,
  buildRemoteAccessViewPath: () => '/new-chat',
}));
const { NewChatPage } = require('./NewChatPage');

describe('new-chat initialization rendering', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.useFakeTimers();
    jest.setSystemTime(0);
    agent.examplePhrases = [];
    state.deviceId = null;
    state.workspaceId = null;
    state.remoteRuntimeAuthReady = true;
    window.matchMedia = jest.fn().mockReturnValue({
      matches: false,
      addEventListener: noop,
      removeEventListener: noop,
      addListener: noop,
      removeListener: noop,
    });
    (globalThis as any).ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  });
  afterEach(() => {
    jest.useRealTimers();
  });
  it('keeps the editor mounted while the next employee workspace and runtime load', async () => {
    state.deviceId = 'mike';
    state.workspaceId = 'squad';
    const { container } = render(<NewChatPage />);
    const input = container.querySelector('[contenteditable]') as HTMLElement;
    expect(input).not.toBeNull();
    await act(async () => {
      input.textContent = 'Unsent employee message';
      fireEvent.input(input);
    });
    await act(async () => {
      state.deviceId = 'agle';
      state.workspaceId = null;
      state.remoteRuntimeAuthReady = false;
      notifyStore();
    });
    expect(container.querySelector('[contenteditable]')).toBe(input);
    expect(input.textContent).toBe('Unsent employee message');
    expect(container.querySelector('button[aria-label="Send message"]')).toBeDisabled();
    fireEvent.keyDown(input, { key: 'Enter', code: 'Enter', shiftKey: false });
    expect(input.textContent).toBe('Unsent employee message');
    expect(container.querySelector('.aglit-new-chat-stream-stage [role="status"]')).not.toBeNull();
    expect(initSession).not.toHaveBeenCalled();
    await act(async () => {
      state.workspaceId = 'squad';
      state.remoteRuntimeAuthReady = true;
      notifyStore();
    });
    expect(container.querySelector('[contenteditable]')).toBe(input);
    expect(input.textContent).toBe('Unsent employee message');
    expect(container.querySelector('button[aria-label="Send message"]')).not.toBeDisabled();
    expect(container.querySelector('.aglit-new-chat-stream-stage [role="status"]')).toBeNull();
  });
  it.each(['resolve', 'reject'] as const)(
    'mounts before initialization and shows the submitted message through a 5000ms %s',
    async outcome => {
      const order: string[] = [];
      initSession.mockImplementation(
        () =>
          new Promise((resolve, reject) => {
            order.push('init-start@' + Date.now());
            setTimeout(() => {
              order.push('init-' + outcome + '@' + Date.now());
              if (outcome === 'reject') reject(new Error('delayed initialization failed'));
              else
                resolve({
                  success: true,
                  sessionId: 'init-regression-session',
                  agentId: 'root-agent',
                });
            }, 5000);
          })
      );
      const { container } = render(<NewChatPage />);
      const input = container.querySelector('[contenteditable]') as HTMLElement;
      expect(input).not.toBeNull();
      expect(input.getAttribute('contenteditable')).toBe('true');
      expect(input.getAttribute('data-placeholder')).toBe('Message Miki');
      expect(initSession).not.toHaveBeenCalled();
      order.push('composer-mounted@' + Date.now());
      await act(async () => {
        input.textContent = 'Hello';
        fireEvent.input(input);
      });
      const send = container.querySelector(
        'button[aria-label="Send message"]'
      ) as HTMLButtonElement;
      expect(send).not.toBeNull();
      await act(async () => {
        fireEvent.click(send);
      });
      expect(initSession).toHaveBeenCalledTimes(1);
      expect(container.querySelector('[contenteditable]')).toBeNull();
      expect(screen.getByRole('log', { name: 'Chat messages' }).textContent).toContain('Hello');
      expect(input.textContent).toBe('');
      expect(input.getAttribute('data-placeholder')).toBe('Message Miki');
      await act(async () => {
        jest.advanceTimersByTime(4999);
      });
      expect(initSession).toHaveBeenCalledTimes(1);
      expect(order).toEqual(['composer-mounted@0', 'init-start@0']);
      expect(container.querySelector('[contenteditable]')).toBeNull();
      expect(screen.getByRole('log', { name: 'Chat messages' }).textContent).toContain('Hello');
      expect(noop).not.toHaveBeenCalledWith('delayed initialization failed');
      order.push('submitted-message-visible@' + Date.now());
      await act(async () => {
        jest.advanceTimersByTime(1);
      });
      expect(initSession).toHaveBeenCalledTimes(1);
      expect(order).toEqual([
        'composer-mounted@0',
        'init-start@0',
        'submitted-message-visible@4999',
        'init-' + outcome + '@5000',
      ]);
      if (outcome === 'reject') {
        expect(noop).toHaveBeenCalledWith('delayed initialization failed');
        const restoredInput = container.querySelector('[contenteditable]') as HTMLElement;
        expect(restoredInput).not.toBeNull();
        expect(restoredInput.textContent).toBe('Hello');
        expect(restoredInput.getAttribute('data-placeholder')).toBe('Message Miki');
        expect(
          (container.querySelector('button[aria-label="Send message"]') as HTMLButtonElement)
            .disabled
        ).toBe(false);
      }
      process.stdout.write(
        'INITIALIZATION_ORDER ' +
          outcome +
          ' ' +
          JSON.stringify(order) +
          ' sessionCreations=' +
          initSession.mock.calls.length +
          '\n'
      );
    }
  );
  it('renders and rotates configured placeholders without creating a session', async () => {
    agent.examplePhrases = ['First configured request', 'Second configured request'];
    const { container } = render(<NewChatPage />);
    const input = container.querySelector('[contenteditable]') as HTMLElement;
    expect(input.getAttribute('data-placeholder')).toBe('Try asking "First configured request"');
    await act(async () => {
      jest.advanceTimersByTime(9000);
    });
    expect(container.querySelector('[contenteditable]')).toBe(input);
    expect(input.getAttribute('data-placeholder')).toBe('Try asking "Second configured request"');
    expect(initSession).not.toHaveBeenCalled();
  });
});

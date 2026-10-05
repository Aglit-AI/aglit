import { type ReactNode, useLayoutEffect } from 'react';

import { useRemoteNewChatLaunchStore } from '../../../stores/remoteNewChatLaunchStore';
import type { MiniChatDescriptor } from '../../../stores/webChatDockStore';

export const mockDock: {
  mockViewedUpdate: { viewed: boolean; canClose: boolean; closed: boolean } | undefined;
  mockDialogMountCount: number;
  mockDialogUnmountCount: number;
  mockAutoLaunchCount: number;
  mockGetChat: jest.Mock;
  mockConversation: Record<string, unknown> | undefined;
  mockCachedConversation: Record<string, unknown> | undefined;
  mockStoredAgentName: string;
  mockActiveSessions: Record<string, Record<string, unknown>>;
  mockSessionRunActive: boolean;
  mockUpdateConversation: jest.Mock;
  mockMarkConversationHydrated: jest.Mock;
  mockChatParticipants: Array<{
    agentId: string;
    deviceId: string;
    sessionId: string;
    displayName: string;
    desktopLabel: string;
    thumbnailUri?: string;
    isActive?: boolean;
  }>;
  mockSelectParticipant: jest.Mock;
  mockUpdateChat: jest.Mock;
  mockAccountScopeKey: string;
  mockChatRevealRequest: { identityKey: string } | null;
  mockAcknowledgeChatReveal: jest.Mock;
} = {
  mockViewedUpdate: undefined,
  mockDialogMountCount: 0,
  mockDialogUnmountCount: 0,
  mockAutoLaunchCount: 0,
  mockGetChat: jest.fn().mockResolvedValue({ success: false }),
  mockConversation: undefined,
  mockCachedConversation: { messages: [{}] },
  mockStoredAgentName: 'Agent',
  mockActiveSessions: {},
  mockSessionRunActive: false,
  mockUpdateConversation: jest.fn(),
  mockMarkConversationHydrated: jest.fn(),
  mockChatParticipants: [],
  mockSelectParticipant: jest.fn(),
  mockUpdateChat: jest.fn(),
  mockAccountScopeKey: 'email:allen@aglit.ai',
  mockChatRevealRequest: null,
  mockAcknowledgeChatReveal: jest.fn(),
};

jest.mock('./miniChatNavigation', () => ({ selectMiniChatDesktop: jest.fn() }));

jest.mock('../live-stream/useAssignedStreamDevices', () => ({
  useAssignedStreamDevices: () => ({
    participants: mockDock.mockChatParticipants,
    selectedParticipant: mockDock.mockChatParticipants[0] ?? null,
    selectParticipant: mockDock.mockSelectParticipant,
  }),
}));

jest.mock('../live-stream/CollapsedStreamPreview', () => ({
  CollapsedStreamPreview: (props: {
    displayName?: string | null;
    deviceId?: string | null;
    onExpand?: () => void;
  }) => (
    <button
      type="button"
      data-testid="mini-chat-desktop-thumbnail"
      data-device-id={props.deviceId}
      onClick={() => props.onExpand?.()}
    >
      {props.displayName}
    </button>
  ),
}));

jest.mock('../dialog/ChatDialog', () => ({
  ChatDialog: (props: {
    autoLaunch?: boolean;
    initialMessage?: string;
    initialSession?: { messages?: Array<{ content?: string }> };
    layout?: string;
    onAutoLaunchComplete?: () => void;
    suppressPublicStreamPane?: boolean;
    additionalStreamPreview?: ReactNode;
    windowed?: boolean;
    preserveLiveStreamOnPresentationChange?: boolean;
  }) => {
    useLayoutEffect(() => {
      mockDock.mockDialogMountCount += 1;
      if (props.autoLaunch) {
        mockDock.mockAutoLaunchCount += 1;
        props.onAutoLaunchComplete?.();
      }
      return () => {
        mockDock.mockDialogUnmountCount += 1;
      };
    }, []);
    return (
      <div
        data-testid="chat-dialog-probe"
        data-layout={props.layout}
        data-stream-pane-suppressed={String(props.suppressPublicStreamPane)}
        data-has-desktop-thumbnails={String(Boolean(props.additionalStreamPreview))}
        data-windowed={String(props.windowed)}
        data-preserve-stream={String(props.preserveLiveStreamOnPresentationChange)}
      >
        {props.initialSession?.messages?.map((message, index) => (
          <p key={index}>{message.content}</p>
        ))}
        {props.additionalStreamPreview}
        <video data-testid="stream-video-probe" />
      </div>
    );
  },
}));

jest.mock('./MiniChatSettingsPopover', () => ({
  MiniChatSettingsPopover: ({ children }: { children: ReactNode }) => (
    <button aria-label="Chat settings">{children}</button>
  ),
}));

jest.mock('../../../hooks/useChatViewedUpdate', () => ({
  useChatViewedUpdate: () => mockDock.mockViewedUpdate,
}));

jest.mock('../../../hooks/usePersistedTaskTitle', () => ({
  usePersistedTaskTitle: () => ({ data: '' }),
  usePersistedTaskMetadata: () => ({ data: undefined }),
}));

jest.mock('../../../hooks/useTaskProjectChat', () => ({
  useTaskProjectChat: () => ({ openProject: undefined, pending: false }),
}));

jest.mock('../../../api/runtime-api', () => ({
  getRuntimeAPI: () => ({
    getChat: mockDock.mockGetChat,
  }),
}));

jest.mock('../../../stores/agentStore', () => ({
  useAgentStore: (selector: (state: unknown) => unknown) =>
    selector({ agents: [{ id: 'agent-1', name: mockDock.mockStoredAgentName }] }),
}));

jest.mock('../../../stores/sessionConversationStore', () => ({
  scopedConversationKey: (id: string, scope: MiniChatDescriptor) =>
    JSON.stringify([scope.deviceId ?? null, scope.workspaceId ?? null, scope.agentId, id]),
  selectScopedConversation: (values: Record<string, unknown>, id: string) => values[id] ?? null,
  useSessionConversationStore: Object.assign(
    (selector: (state: unknown) => unknown) =>
      selector({
        conversations: mockDock.mockConversation
          ? {
              'session-1': mockDock.mockConversation,
              'session-2': { ...mockDock.mockConversation, id: 'session-2' },
              'session-3': { ...mockDock.mockConversation, id: 'session-3' },
            }
          : {},
      }),
    {
      getState: () => ({
        getConversation: () => mockDock.mockCachedConversation,
        updateConversation: mockDock.mockUpdateConversation,
        markConversationHydrated: mockDock.mockMarkConversationHydrated,
      }),
    }
  ),
}));

jest.mock('../../../stores/sessionStreamingStore', () => ({
  deriveSessionActivityState: () => ({ isRunActive: mockDock.mockSessionRunActive }),
  useSessionStreamingStore: (selector: (state: unknown) => unknown) =>
    selector({ activeSessions: mockDock.mockActiveSessions, isActive: () => false }),
}));

jest.mock('../../../stores/webChatDockStore', () => ({
  miniChatIdentityKey: (scope: MiniChatDescriptor) =>
    JSON.stringify([
      scope.deviceId ?? null,
      scope.workspaceId ?? null,
      scope.agentId,
      scope.sessionId,
    ]),
  resolveMiniChatTitle: () => ({ title: '', hasExplicitTitle: false }),
  useWebChatDockStore: (selector: (state: unknown) => unknown) =>
    selector({
      updateChat: mockDock.mockUpdateChat,
      accountScopeKey: mockDock.mockAccountScopeKey,
      chatRevealRequest: mockDock.mockChatRevealRequest,
      acknowledgeChatReveal: mockDock.mockAcknowledgeChatReveal,
    }),
}));

export const chat: MiniChatDescriptor = {
  sessionId: 'session-1',
  agentId: 'agent-1',
  title: 'Persistent stream chat',
  hasExplicitTitle: true,
  participants: [{ id: 'agent-1', name: 'Agent' }],
  workspaceId: 'workspace-1',
  deviceId: 'device-1',
};

export function resetWebChatDockTestState() {
  mockDock.mockViewedUpdate = { viewed: true, canClose: true, closed: false };
  mockDock.mockDialogMountCount = 0;
  mockDock.mockDialogUnmountCount = 0;
  mockDock.mockAutoLaunchCount = 0;
  mockDock.mockUpdateChat.mockReset();
  mockDock.mockGetChat.mockClear();
  mockDock.mockUpdateConversation.mockReset();
  mockDock.mockMarkConversationHydrated.mockReset();
  mockDock.mockConversation = undefined;
  mockDock.mockCachedConversation = { messages: [{}] };
  mockDock.mockStoredAgentName = 'Agent';
  mockDock.mockActiveSessions = {};
  mockDock.mockSessionRunActive = false;
  mockDock.mockChatParticipants = [];
  mockDock.mockSelectParticipant.mockReset();
  window.sessionStorage.clear();
  mockDock.mockAccountScopeKey = 'email:allen@aglit.ai';
  mockDock.mockChatRevealRequest = null;
  mockDock.mockAcknowledgeChatReveal.mockReset();
  useRemoteNewChatLaunchStore.setState({ pendingBySessionId: {} });
}

// Load the real subject after its test doubles have been registered.
export const { WebChatDock } = require('./WebChatDock') as typeof import('./WebChatDock');
export const { selectMiniChatDesktop } =
  require('./miniChatNavigation') as typeof import('./miniChatNavigation');

import { useRef, useState } from 'react';
import { render, screen } from '@testing-library/react';
import { useSessionEventProcessor } from './useSessionEventProcessor';

jest.mock('../../../hooks/internal/sessionEventsManager', () => ({
  sessionEventsManager: {
    isSubscribed: () => true,
    getSessionEvents: () => [],
    subscribe: () => () => {},
  },
}));
jest.mock('../../../stores/sessionConversationStore', () => ({
  useSessionConversationStore: () => null,
  areConversationsEquivalent: () => true,
}));
jest.mock('../../../utils/taskAssignmentSignature', () => ({
  enrichTaskAssignmentSnapshot: (value: unknown) => value,
}));
jest.mock('./taskAssignmentAttention', () => ({ taskAssignmentAttention: () => null }));
jest.mock('./chatDialogStateHelpers', () => ({
  isResolvedApprovalExecution: () => false,
  isPendingApprovalExecution: () => true,
  resolveExecuteToolsParentExecutionId: () => null,
  isExecuteToolsPendingExecution: () => false,
  buildPausedActionFromPendingExecution: () => ({
    id: 'old-approval', type: 'tool', status: 'pending', sessionId: 'session-1',
  }),
}));

function ApprovalHarness({ manual = false }: { manual?: boolean }) {
  const [pending, setPending] = useState<any>(null);
  const sessionIdRef = useRef('session-1');
  const context = useRef({});
  const cursors = useRef({});
  const events = useRef({});
  const buffers = useRef({});
  const signatures = useRef({});
  const attempts = useRef({});
  const processor = useRef(() => {});
  const [currentSession, setCurrentSession] = useState<any>({
    id: 'session-1', employeeId: 'employee-1', toolExecutions: [{ id: 'old-approval' }],
  });
  useSessionEventProcessor({
    sessionId: 'session-1', currentSession, storeSessionKey: 'session-1',
    authoritativeConversation: null, authoritativeHydratedAt: 0,
    employeeId: 'employee-1', resolvedAgent: null,
    storeSessionEnded: false, storeSessionStopped: manual,
    pendingToolApproval: pending, setPendingToolApproval: setPending,
    sessionIdRef, initialSession: null,
    processedEventCursorsRef: cursors, liveProcessedEventBufferRef: buffers,
    lastLiveEventSignatureRef: signatures, serializeEvent: () => null,
    processStreamEventRef: processor,
    storeActiveSession: manual ? { pausedAction: { type: 'manual', id: 'manual-stop' } as any } : null,
    wasResolvedApproval: () => false, resolvedApprovalVersion: 0,
    isOpen: true, hydrateSession: async () => {},
    pendingApprovalHydrationAttemptAtRef: attempts, clearPausedAction: () => {},
    sessionContextRef: context, sessionEventsRef: events, setCurrentSession,
  });
  return <div>{pending?.id ?? 'no approval'}</div>;
}

it('does not revive historical approval records after a manual stop', () => {
  render(<ApprovalHarness manual />);
  expect(screen.getByText('no approval')).toBeTruthy();
});

it('recovers pending approvals from history when no authoritative pause exists', () => {
  render(<ApprovalHarness />);
  expect(screen.getByText('old-approval')).toBeTruthy();
});

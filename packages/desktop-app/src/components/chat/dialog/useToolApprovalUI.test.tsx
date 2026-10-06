import { type SessionPausedAction, createToolPresentation } from '@aglit-ai/types';
import { act, renderHook } from '@testing-library/react';

import { useToolApprovalUI } from './useToolApprovalUI';

jest.mock('@/components/shared/SecureMedia', () => ({
  resolveSessionAssetSrc: jest.fn(() => null),
}));

const pendingApproval = {
  id: 'ee34f4e6-015c-4668-aedb-bcfc0d893077',
  type: 'tool',
  status: 'pending',
  sessionId: '2ee863e1-f5b9-493b-8da1-d18f03a06410',
  agentId: 'aglit-agle-agent',
  createdAt: new Date('2026-08-24T19:01:58.058Z'),
  tool: {
    name: 'p1_terminal',
    presentation: createToolPresentation({
      toolName: 'p1_terminal',
      displayName: 'Terminal',
    }),
    arguments: { command: 'pnpm run dev:web' },
  },
} satisfies SessionPausedAction;

const buildOptions = (approval: SessionPausedAction | null) => ({
  pendingToolApproval: approval,
  approvingToolId: null,
  rejectingToolId: null,
  isVoiceMode: false,
  autoApproveTools: false,
  avatarOverlayActive: false,
  liveStreams: [],
  sessionIdForStreams: pendingApproval.sessionId ?? null,
  approvalOwnerSessionId: pendingApproval.sessionId ?? null,
  currentSessionToolExecutions: [],
  initialSessionToolExecutions: [],
  getStreamFromStore: () => null,
});

describe('useToolApprovalUI', () => {
  beforeEach(() => sessionStorage.clear());

  it('keeps a dismissed approval closed after the chat reconnects and remounts', () => {
    const first = renderHook(() => useToolApprovalUI(buildOptions(pendingApproval)));
    act(() => {
      first.result.current.dismissApproval();
      first.result.current.clearStickyApproval();
    });
    first.unmount();
    const second = renderHook(() => useToolApprovalUI(buildOptions({ ...pendingApproval })));
    expect(second.result.current.shouldShowApprovalDialog).toBe(false);
    expect(second.result.current.effectivePendingApproval?.id).toBe(pendingApproval.id);
    act(() => {
      second.result.current.clearDismissedApproval();
      second.result.current.setShowAvatarApprovalDialog(true);
    });
    expect(second.result.current.shouldShowApprovalDialog).toBe(true);
  });

  it('keeps a dismissed approval closed while deciding and after a refresh replay', () => {
    const { result, rerender } = renderHook(
      ({ approval, approvingToolId }) =>
        useToolApprovalUI({ ...buildOptions(approval), approvingToolId }),
      {
        initialProps: {
          approval: pendingApproval as SessionPausedAction | null,
          approvingToolId: null as string | null,
        },
      }
    );
    expect(result.current.shouldShowApprovalDialog).toBe(true);
    act(() => {
      result.current.dismissApproval();
      result.current.clearStickyApproval();
    });
    rerender({ approval: pendingApproval, approvingToolId: pendingApproval.id });
    expect(result.current.shouldShowApprovalDialog).toBe(false);
    rerender({ approval: null, approvingToolId: pendingApproval.id });
    rerender({ approval: { ...pendingApproval }, approvingToolId: null });
    expect(result.current.shouldShowApprovalDialog).toBe(false);
    expect(result.current.effectivePendingApproval?.id).toBe(pendingApproval.id);
    act(() => {
      result.current.clearDismissedApproval();
      result.current.setShowAvatarApprovalDialog(true);
    });
    expect(result.current.shouldShowApprovalDialog).toBe(true);
  });

  it('opens a new approval after a dismissed request disappears', () => {
    const { result, rerender } = renderHook(
      ({ approval }) => useToolApprovalUI(buildOptions(approval)),
      { initialProps: { approval: pendingApproval as SessionPausedAction | null } }
    );
    act(() => {
      result.current.dismissApproval();
      result.current.clearStickyApproval();
    });
    rerender({ approval: null });
    rerender({ approval: { ...pendingApproval, id: 'new-approval' } });
    expect(result.current.shouldShowApprovalDialog).toBe(true);
    expect(result.current.effectivePendingApproval?.id).toBe('new-approval');
  });

  it('does not retain an approval after authoritative pending state clears', () => {
    const { result, rerender } = renderHook(
      ({ approval }) => useToolApprovalUI(buildOptions(approval)),
      { initialProps: { approval: pendingApproval as SessionPausedAction | null } }
    );

    expect(result.current.effectivePendingApproval?.id).toBe(pendingApproval.id);

    rerender({ approval: null });

    expect(result.current.effectivePendingApproval).toBeNull();
    expect(result.current.visiblePendingApproval).toBeNull();
    expect(result.current.shouldShowApprovalDialog).toBe(false);
  });

  it.each([
    { approvingToolId: pendingApproval.id, rejectingToolId: null },
    { approvingToolId: null, rejectingToolId: pendingApproval.id },
  ])(
    'keeps the approval visible until an in-flight decision is confirmed',
    ({ approvingToolId, rejectingToolId }) => {
      const { result } = renderHook(() =>
        useToolApprovalUI({
          ...buildOptions(pendingApproval),
          approvingToolId,
          rejectingToolId,
        })
      );

      expect(result.current.visiblePendingApproval?.id).toBe(pendingApproval.id);
      expect(result.current.shouldShowApprovalDialog).toBe(true);
      expect(result.current.approvalLoadingState).toEqual({
        isApproving: approvingToolId === pendingApproval.id,
        isRejecting: rejectingToolId === pendingApproval.id,
      });
    }
  );

  it.each([
    { label: 'raw input waiter', manualActions: [] },
    {
      label: 'stale clarification with a legacy Continue action',
      manualActions: [{ id: 'continue', label: 'Continue' }],
    },
  ])('never presents a manual $label as a tool approval', ({ manualActions }) => {
    const manualWaiter = {
      id: 'legacy-request-clarification',
      type: 'manual',
      status: 'pending',
      sessionId: pendingApproval.sessionId,
      agentId: pendingApproval.agentId,
      createdAt: new Date('2026-08-28T18:00:00.000Z'),
      message: 'Choose deployment scope',
      manualActions,
      tool: {
        name: 'p1_system',
        presentation: createToolPresentation({
          toolName: 'p1_system',
          displayName: 'Waiting for your answer',
        }),
        arguments: {
          action: 'request_clarification',
          summary: 'Choose deployment scope',
        },
      },
    } satisfies SessionPausedAction;

    const { result } = renderHook(() => useToolApprovalUI(buildOptions(manualWaiter)));

    expect(result.current.effectivePendingApproval).toBeNull();
    expect(result.current.visiblePendingApproval).toBeNull();
    expect(result.current.shouldShowApprovalDialog).toBe(false);
    expect(result.current.approvalMockExecution).toBeNull();
  });

  it('never presents an approval owned by another exact chat session', () => {
    const { result } = renderHook(() =>
      useToolApprovalUI({
        ...buildOptions(pendingApproval),
        approvalOwnerSessionId: 'different-session-id',
      })
    );

    expect(result.current.effectivePendingApproval).toBeNull();
    expect(result.current.visiblePendingApproval).toBeNull();
    expect(result.current.shouldShowApprovalDialog).toBe(false);
  });

  it.each([
    { approvalOwnerSessionId: null, approvalSessionId: pendingApproval.sessionId },
    { approvalOwnerSessionId: pendingApproval.sessionId, approvalSessionId: undefined },
  ])(
    'denies approval presentation when either exact session identity is missing',
    ({ approvalOwnerSessionId, approvalSessionId }) => {
      const approval = { ...pendingApproval, sessionId: approvalSessionId };
      const { result } = renderHook(() =>
        useToolApprovalUI({
          ...buildOptions(approval),
          approvalOwnerSessionId,
        })
      );

      expect(result.current.effectivePendingApproval).toBeNull();
      expect(result.current.shouldShowApprovalDialog).toBe(false);
    }
  );
});

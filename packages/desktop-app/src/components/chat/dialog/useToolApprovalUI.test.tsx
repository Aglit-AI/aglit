import { type SessionPausedAction, createToolPresentation } from '@aglit-ai/types';
import { renderHook } from '@testing-library/react';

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
  currentSessionToolExecutions: [],
  initialSessionToolExecutions: [],
  getStreamFromStore: () => null,
});

describe('useToolApprovalUI', () => {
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
});

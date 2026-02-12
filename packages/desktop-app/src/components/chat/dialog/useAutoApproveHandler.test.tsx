/// <reference types="jest" />
/**
 * useAutoApproveHandler.test.tsx
 *
 * Unit tests for the auto-approve handler hook.
 */
import { useRef, useState } from 'react';

import { fireEvent, render, screen } from '@testing-library/react';

import { useAutoApproveHandler } from './useAutoApproveHandler';

const executeToolMock = jest.fn();
const clearPausedActionMock = jest.fn();

jest.mock('../../../hooks/useToolsAPI', () => ({
  executeTool: (...args: unknown[]) => executeToolMock(...args),
}));

jest.mock('../../../stores/sessionStreamingStore', () => ({
  useSessionStreamingStore: {
    getState: () => ({
      clearPausedAction: (...args: unknown[]) => clearPausedActionMock(...args),
    }),
  },
}));

const TestHarness = ({
  requireApproval,
}: {
  requireApproval: (reason: string) => Promise<boolean>;
}) => {
  const [autoApproveTools, setAutoApproveTools] = useState(false);
  const autoApproveOverrideRef = useRef<{ value: boolean; timestamp: number } | null>(null);

  const { handleApproveAllTools } = useAutoApproveHandler({
    agentId: 'agent-1',
    sessionId: 'session-1',
    fallbackSessionId: null,
    autoApproveTools,
    setAutoApproveTools,
    autoApproveOverrideRef,
    pendingToolApproval: null,
    requireApproval,
  });

  return (
    <button type="button" onClick={() => void handleApproveAllTools()}>
      Autopilot
    </button>
  );
};

describe('useAutoApproveHandler', () => {
  beforeEach(() => {
    executeToolMock.mockReset();
    clearPausedActionMock.mockReset();
  });

  it('requires approval and calls approve_all', async () => {
    const requireApproval = jest.fn().mockResolvedValue(true);
    executeToolMock.mockResolvedValue({ success: true });

    render(<TestHarness requireApproval={requireApproval} />);
    fireEvent.click(screen.getByText('Autopilot'));

    await new Promise(resolve => setTimeout(resolve, 0));

    expect(requireApproval).toHaveBeenCalledWith('Approve all pending tools');
    expect(executeToolMock).toHaveBeenCalledWith({
      toolName: 'p1_approvals',
      args: {
        action: 'approve_all',
        sessionId: 'session-1',
        skipTouchId: true,
      },
      agentId: 'agent-1',
      sessionId: 'session-1',
      x_aglit_ai_tool_reason: 'UI: Approve all pending tools',
    });
    expect(clearPausedActionMock).toHaveBeenCalledWith('session-1');
  });
});

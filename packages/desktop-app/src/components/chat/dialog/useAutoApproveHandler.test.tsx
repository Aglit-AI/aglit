/// <reference types="jest" />
/**
 * useAutoApproveHandler.test.tsx
 *
 * Unit tests for the auto-approve handler hook.
 */

import { fireEvent, render, screen } from '@testing-library/react';
import { useRef, useState } from 'react';

import { useAutoApproveHandler } from './useAutoApproveHandler';

const executeToolMock = jest.fn();
const markSessionActiveMock = jest.fn();

jest.mock('../../../hooks/useToolsAPI', () => ({
  executeTool: (...args: unknown[]) => executeToolMock(...args),
}));

jest.mock('../../../stores/sessionStreamingStore', () => ({
  useSessionStreamingStore: {
    getState: () => ({
      markSessionActive: (...args: unknown[]) => markSessionActiveMock(...args),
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
    onApprovePendingTool: jest.fn(),
    requireApproval,
  });

  return (
    <button type="button" onClick={() => void handleApproveAllTools()}>
      Approve All
    </button>
  );
};

describe('useAutoApproveHandler', () => {
  beforeEach(() => {
    executeToolMock.mockReset();
    markSessionActiveMock.mockReset();
  });

  it('requires approval and calls approve_all', async () => {
    const requireApproval = jest.fn().mockResolvedValue(true);
    executeToolMock.mockResolvedValue({ success: true });

    render(<TestHarness requireApproval={requireApproval} />);
    fireEvent.click(screen.getByText('Approve All'));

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
      x_aglit_tool_reason: 'UI: Approve all pending tools',
    });
  });
});

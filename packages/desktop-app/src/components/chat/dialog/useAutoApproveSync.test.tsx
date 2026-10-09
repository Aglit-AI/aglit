import { renderHook } from '@testing-library/react';

import { useAutoApproveSync } from './useAutoApproveHandler';

const mockExecuteTool = jest.fn().mockResolvedValue({ success: true });
jest.mock('../../../hooks/useToolsAPI', () => ({
  executeTool: (...args: unknown[]) => mockExecuteTool(...args),
}));
jest.mock('../../../stores/sessionStreamingStore', () => ({ useSessionStreamingStore: {} }));
jest.mock('../../../utils/chatApprovalRequests', () => ({}));

it('keeps a newly enabled autopilot while the session snapshot is still stale', () => {
  const setAutoApproveTools = jest.fn();
  const updateLocalSessionContext = jest.fn();
  const autoApproveOverrideRef = { current: null as { value: boolean; timestamp: number } | null };
  const options = {
    isOpen: true,
    initialAutopilotEnabled: false,
    autoApproveTools: false,
    setAutoApproveTools,
    autoApproveOverrideRef,
    currentSessionId: 'session-1',
    currentSessionAutoApproveTools: false,
    agentId: 'agent-1',
    updateLocalSessionContext,
  };
  const { rerender } = renderHook(props => useAutoApproveSync(props), { initialProps: options });
  setAutoApproveTools.mockClear();
  autoApproveOverrideRef.current = { value: true, timestamp: Date.now() };
  rerender({ ...options, autoApproveTools: true });
  expect(setAutoApproveTools).not.toHaveBeenCalledWith(false);
  expect(autoApproveOverrideRef.current?.value).toBe(true);
  expect(updateLocalSessionContext).toHaveBeenCalledWith('session-1', { autoApproveTools: true });
});

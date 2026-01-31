/// <reference types="jest" />
import { fireEvent, render, screen } from '@testing-library/react';

import { useVisualStreamInteraction } from './useVisualStreamInteraction';

const executeToolMock = jest.fn();

jest.mock('../../../hooks/useToolsAPI', () => ({
  executeTool: (...args: unknown[]) => executeToolMock(...args),
}));

const ClickHarness = ({
  streamType,
  windowId,
  tabId,
}: {
  streamType: 'browser' | 'app';
  windowId?: string;
  tabId?: number;
}) => {
  const interaction = useVisualStreamInteraction({
    sessionId: 'session-1',
    agentId: 'agent-1',
    streamType,
    windowId,
    tabId,
    appId: streamType === 'app' ? 'com.google.Chrome' : 'browser',
    enabled: true,
  });

  return (
    <>
      <button type="button" onClick={() => void interaction.click({ x: 10, y: 20 })}>
        Click
      </button>
      <button
        type="button"
        onClick={() => void interaction.scroll({ deltaX: 0, deltaY: 120, x: 10, y: 20 })}
      >
        Scroll
      </button>
    </>
  );
};

describe('useVisualStreamInteraction', () => {
  beforeEach(() => {
    executeToolMock.mockReset();
  });

  it('routes browser click interactions to p1_browser', async () => {
    render(<ClickHarness streamType="browser" windowId="644907453" tabId={644907453} />);

    fireEvent.click(screen.getByText('Click'));
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(executeToolMock).toHaveBeenCalledWith({
      toolName: 'p1_browser',
      args: {
        action: 'click',
        x: 10,
        y: 20,
        clickType: 'left',
        windowId: '644907453',
        tabId: 644907453,
      },
      agentId: 'agent-1',
      sessionId: 'session-1',
      x_aglit_ai_tool_reason: 'UI: User click on live stream',
      userInitiated: true,
    });
  });

  it('routes browser scroll interactions to p1_browser', async () => {
    render(<ClickHarness streamType="browser" windowId="644907453" tabId={644907453} />);

    fireEvent.click(screen.getByText('Scroll'));
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(executeToolMock).toHaveBeenCalledWith({
      toolName: 'p1_browser',
      args: {
        action: 'scroll',
        deltaX: 0,
        deltaY: 120,
        x: 10,
        y: 20,
        direction: 'down',
        amount: 120,
        windowId: '644907453',
        tabId: 644907453,
      },
      agentId: 'agent-1',
      sessionId: 'session-1',
      x_aglit_ai_tool_reason: 'UI: User scroll on live stream',
      userInitiated: true,
    });
  });
});

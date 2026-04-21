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

  it('does not fall back to tool execution for browser clicks', async () => {
    render(<ClickHarness streamType="browser" windowId="644907453" tabId={644907453} />);

    fireEvent.click(screen.getByText('Click'));
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(executeToolMock).not.toHaveBeenCalled();
  });

  it('does not fall back to tool execution for browser scroll', async () => {
    render(<ClickHarness streamType="browser" windowId="644907453" tabId={644907453} />);

    fireEvent.click(screen.getByText('Scroll'));
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(executeToolMock).not.toHaveBeenCalled();
  });
});

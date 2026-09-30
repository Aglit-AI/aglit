import type { ToolExecutionRecord } from '@aglit-ai/types';
import { fireEvent, render, screen } from '@testing-library/react';

import { TurnActivityCard, selectTurnActivityTool } from './TurnActivityCard';

jest.mock('../shared/ToolExecutionPill', () => ({
  isToolExecutionHiddenFromPill: (tool: ToolExecutionRecord) =>
    tool.hiddenFromConversation === true || tool.metadata?.hiddenFromConversation === true,
  ToolExecutionPill: ({
    tool,
    onToolClick,
  }: {
    tool: ToolExecutionRecord;
    onToolClick: (tool: ToolExecutionRecord) => void;
  }) => <button onClick={() => onToolClick(tool)}>{tool.id}</button>,
}));

const makeTool = (
  id: string,
  timestamp: number,
  extra: Partial<ToolExecutionRecord> = {}
): ToolExecutionRecord =>
  ({
    id,
    timestamp: new Date(timestamp),
    toolName: 'p1_employee',
    ...extra,
  }) as ToolExecutionRecord;

it('keeps an older executing tool visible after a newer user turn or completed tool', () => {
  const running = makeTool('still-running', 1000, { metadata: { isExecuting: true } });
  const finished = makeTool('finished', 3000);
  const onToolClick = jest.fn();
  render(<TurnActivityCard tools={[running, finished]} onToolClick={onToolClick} />);
  expect(screen.getByRole('status')).toHaveTextContent('Tool in progress');
  fireEvent.click(screen.getByRole('button', { name: 'still-running' }));
  expect(onToolClick).toHaveBeenCalledWith(running);
});

it('shows the last completed tool without claiming it is blocking or acknowledging the user', () => {
  const failed = makeTool('skipped', 3000, { isError: true, metadata: { isExecuting: true } });
  render(<TurnActivityCard tools={[failed]} onToolClick={jest.fn()} />);
  const status = screen.getByRole('status');
  expect(status).toHaveTextContent('Waiting for response');
  expect(status).toHaveTextContent('Last tool');
  expect(status).not.toHaveTextContent('Tool in progress');
  expect(status).not.toHaveAttribute('data-message-author');
});

it('uses the newest visible tool and excludes hidden UI hydration', () => {
  const latest = makeTool('latest', 3000);
  const hidden = makeTool('hydration', 4000, { hiddenFromConversation: true });
  expect(selectTurnActivityTool([latest, makeTool('older', 1000), hidden])).toBe(latest);
});

it('shows waiting feedback when the provider has no tool yet', () => {
  render(<TurnActivityCard tools={[]} onToolClick={jest.fn()} />);
  expect(screen.getByRole('status')).toHaveTextContent('Waiting for response');
  expect(screen.queryByRole('button')).toBeNull();
});

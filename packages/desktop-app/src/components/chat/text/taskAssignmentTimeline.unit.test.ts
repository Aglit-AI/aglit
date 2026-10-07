jest.mock('../shared/TaskActivityCard', () => ({
  TaskActivityCard: () => null,
}));
jest.mock('../utils/toolPreview', () => ({
  resolveToolPreviewMetadata: (tool: any) => tool.metadata,
}));
import { addTaskAssignmentEntries } from './taskAssignmentTimeline';

const timestamp = new Date('2026-10-07T17:00:00.000Z');
const metadata = {
  taskMessage: {
    senderName: 'Agle',
    destinationLabel: 'AGLI-21',
    message: 'Please review.',
  },
};
const tool = {
  id: 'send-one',
  toolName: 'p1_employee',
  timestamp,
  arguments: { action: 'continue' },
  result: 'delivered',
  metadata,
} as any;

it('shows a live send receipt once and replaces it with its persisted conversation card', () => {
  expect(addTaskAssignmentEntries([], [tool, tool])).toEqual([
    expect.objectContaining({ type: 'task-message', data: tool }),
  ]);
  const card = {
    type: 'message',
    timestamp,
    data: {
      role: 'system',
      content: 'Agle says to AGLI-21: Please review.',
      toolUseId: 'send-one',
      metadata: { source: 'task_message', ...metadata },
    },
  } as any;
  expect(addTaskAssignmentEntries([card], [tool])).toEqual([card]);
});

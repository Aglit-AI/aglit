import { render } from '@testing-library/react';

import type { MiniChatDescriptor } from '../../../stores/webChatDockStore';
import { CompactChatHeader } from './CompactChatHeader';

let mockPersistedTaskMetadata:
  | { title: string; ticketLabel: string; requestedByEmail: string }
  | undefined;

jest.mock('./MiniChatSettingsPopover', () => ({
  MiniChatSettingsPopover: () => null,
}));

jest.mock('../../../hooks/usePersistedTaskTitle', () => ({
  usePersistedTaskMetadata: () => ({ data: mockPersistedTaskMetadata }),
}));

describe('CompactChatHeader', () => {
  beforeEach(() => {
    mockPersistedTaskMetadata = undefined;
  });

  it('shows the task ID before the agent and requester email', () => {
    const chat: MiniChatDescriptor = {
      sessionId: 'session-1',
      agentId: 'agent-1',
      title: 'Create Validator',
      participants: [{ id: 'agent-1', name: 'Agle' }],
      ticketLabel: 'TASK-43',
      requestedByEmail: 'Allen@Aglit.AI',
    };

    const { getByText, container } = render(<CompactChatHeader chat={chat} />);

    expect(getByText('TASK-43 • Agle')).toBeTruthy();
    expect(getByText('allen@aglit.ai')).toBeTruthy();
    const text = container.textContent ?? '';
    expect(text.indexOf('TASK-43')).toBeLessThan(text.indexOf('Agle'));
    expect(text.indexOf('Agle')).toBeLessThan(text.indexOf('allen@aglit.ai'));
    expect(text).not.toContain('Task TASK-43');
  });

  it('fills legacy session identity from the authoritative task record', () => {
    mockPersistedTaskMetadata = {
      title: 'Create Validator',
      ticketLabel: 'TASK-44',
      requestedByEmail: 'allen@aglit.ai',
    };
    const chat: MiniChatDescriptor = {
      sessionId: 'session-legacy',
      agentId: 'agent-1',
      title: 'Create Validator',
      participants: [{ id: 'agent-1', name: 'Agle' }],
      taskId: 'task-uuid',
    };

    const { getByText } = render(<CompactChatHeader chat={chat} />);

    expect(getByText('TASK-44 • Agle')).toBeTruthy();
    expect(getByText('allen@aglit.ai')).toBeTruthy();
  });
});

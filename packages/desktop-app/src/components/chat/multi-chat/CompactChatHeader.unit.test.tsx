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

  it('retains unread black styling on an expanded chat until its receipt is viewed', () => {
    const chat: MiniChatDescriptor = {
      sessionId: 'expanded',
      agentId: 'mike',
      title: 'Review result',
      participants: [{ id: 'mike', name: 'Mike' }],
    };
    const { container, rerender } = render(
      <CompactChatHeader chat={chat} attention="reply" onMinimize={() => undefined} />
    );
    expect(container.querySelector('header')?.className).toContain('bg-neutral-950');
    expect(container.querySelector('button')?.className).toContain('text-neutral-300');
    rerender(<CompactChatHeader chat={chat} attention={null} />);
    expect(container.querySelector('header')?.className).toContain('bg-white');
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

  it('renders every confirmed participant beyond the former three-agent limit', () => {
    const names = ['Agle', 'Miki', 'Brian', 'Mike'];
    const { getAllByRole } = render(
      <CompactChatHeader
        chat={{
          sessionId: 'existing-chat',
          agentId: 'agle',
          title: 'Manager review',
          participants: names.map(name => ({ id: name.toLowerCase(), name })),
        }}
      />
    );
    expect(getAllByRole('img').map(element => element.getAttribute('aria-label'))).toEqual(names);
  });

  it('keeps the employee identity when the manager is the first participant', () => {
    const { getByText, queryByText, getAllByRole } = render(
      <CompactChatHeader
        chat={{
          sessionId: 'employee-chat',
          agentId: 'agle',
          title: 'Verify capacity',
          ticketLabel: 'AGLI-17',
          participants: [
            { id: 'mike', name: 'Mike' },
            { id: 'agle', name: 'Agle' },
          ],
        }}
      />
    );
    expect(getByText('AGLI-17 • Agle')).toBeTruthy();
    expect(queryByText('AGLI-17 • Mike')).toBeNull();
    expect(getAllByRole('img').map(element => element.getAttribute('aria-label'))).toEqual([
      'Mike',
      'Agle',
    ]);
  });
});

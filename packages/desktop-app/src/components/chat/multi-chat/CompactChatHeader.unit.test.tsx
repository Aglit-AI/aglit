import type { ReactNode } from 'react';

import { fireEvent, render } from '@testing-library/react';

import type { MiniChatDescriptor } from '../../../stores/webChatDockStore';
import type { PersistedTaskPresentationMetadata } from '../../../utils/persistedTaskTitle';
import { CompactChatHeader } from './CompactChatHeader';

let mockPersistedTaskMetadata: PersistedTaskPresentationMetadata | undefined;
const mockOpenProject = jest.fn();
const mockSetStarred = jest.fn();
jest.mock('../../../hooks/useChatStars', () => ({
  chatStarIdentity: (ref: Record<string, unknown>) => JSON.stringify([ref.workspaceId, ref.deviceId, ref.agentId, ref.sessionId]),
  useChatStars: () => ({ choices: [{ workspaceId: 'workspace', deviceId: 'device', agentId: 'agle', sessionId: 'chat', starred: false }], ready: true, pending: [], setStarred: mockSetStarred }),
}));
jest.mock('../../../api/runtime-api', () => ({ getRuntimeAPI: () => ({ getChat: () => Promise.resolve({}) }) }));

jest.mock('../../../hooks/useTaskProjectChat', () => ({
  useTaskProjectChat: () => ({ openProject: mockOpenProject, pending: false }),
}));

jest.mock('./MiniChatSettingsPopover', () => ({
  MiniChatSettingsPopover: ({
    chat,
    children,
    buttonClassName,
  }: {
    chat: MiniChatDescriptor;
    children: ReactNode;
    buttonClassName: string;
  }) => (
    <button
      type="button"
      className={buttonClassName}
      aria-label="Chat settings"
      data-testid="settings-name"
      data-title={chat.title}
      data-task={chat.taskId}
    >
      {children}
    </button>
  ),
}));

jest.mock('../../../hooks/usePersistedTaskTitle', () => ({
  usePersistedTaskMetadata: () => ({ data: mockPersistedTaskMetadata }),
}));

describe('CompactChatHeader', () => {
  it('reveals an overflowing header title and favorites the current scoped chat', () => {
    const chat: MiniChatDescriptor = { sessionId: 'chat', agentId: 'agle', workspaceId: 'workspace', deviceId: 'device', title: 'A longer chat title', participants: [] };
    const { getByText, getByRole } = render(<CompactChatHeader chat={chat} />);
    const text = getByText(chat.title);
    const viewport = text.parentElement!;
    Object.defineProperty(viewport, 'clientWidth', { value: 100 });
    Object.defineProperty(text, 'scrollWidth', { value: 220 });
    const animate = jest.fn(() => ({ cancel: jest.fn() }));
    text.animate = animate as unknown as typeof text.animate;
    fireEvent.mouseEnter(viewport);
    expect(animate).toHaveBeenCalled();
    fireEvent.click(getByRole('button', { name: `Star ${chat.title}` }));
    expect(mockSetStarred).toHaveBeenCalledWith({ workspaceId: 'workspace', deviceId: 'device', agentId: 'agle', sessionId: 'chat' }, true);
  });
  it.each(['input', 'approval'] as const)(
    'shows an accessible %s exclamation beside an expanded title',
    attention => {
      const { getByRole, getByText } = render(
        <CompactChatHeader
          attention={attention}
          chat={{
            sessionId: 'waiting',
            agentId: 'agle',
            title: 'Repair chat',
            participants: [],
          }}
        />
      );
      expect(
        getByRole('img', {
          name: attention === 'input' ? 'Input needed' : 'Approval needed',
        })
      ).toBeTruthy();
      expect(getByText('Repair chat')).toBeTruthy();
      expect(getByRole('button', { name: 'Chat settings' })).toBeTruthy();
    }
  );
  beforeEach(() => {
    mockPersistedTaskMetadata = undefined;
    mockOpenProject.mockClear();
  });

  it('refreshes the rename baseline from the canonical name without changing task identity', () => {
    const chat: MiniChatDescriptor = {
      sessionId: 'same-session',
      agentId: 'owner',
      taskId: 'same-task',
      title: 'Original',
      participants: [],
    };
    mockPersistedTaskMetadata = {
      title: 'Original',
      ticketLabel: 'AGLI-2608',
      requestedByEmail: 'allen@aglit.ai',
    };
    const { getByTestId, getByText, rerender } = render(<CompactChatHeader chat={chat} />);
    mockPersistedTaskMetadata = { ...mockPersistedTaskMetadata, title: 'Renamed' };
    rerender(<CompactChatHeader chat={chat} />);
    expect(getByText('Renamed')).toBeTruthy();
    expect(getByTestId('settings-name').getAttribute('data-title')).toBe('Renamed');
    expect(getByTestId('settings-name').getAttribute('data-task')).toBe('same-task');
    mockPersistedTaskMetadata = { ...mockPersistedTaskMetadata, title: 'Original' };
    rerender(<CompactChatHeader chat={chat} />);
    expect(getByTestId('settings-name').getAttribute('data-title')).toBe('Original');
  });

  it('places one colored parent Project icon before the task ID and opens that Project', () => {
    mockPersistedTaskMetadata = {
      title: 'Repair Tasks',
      ticketLabel: 'TASK-43',
      requestedByEmail: '',
      project: { id: 'canonical-project', name: 'Sprint', color: '#10b981', isSelf: false },
    };
    const { container, getByRole } = render(
      <CompactChatHeader
        chat={{ sessionId: 'existing', agentId: 'agle', title: 'Repair Tasks', participants: [] }}
      />
    );
    const button = getByRole('button', { name: 'Open Project: Sprint' });
    expect(button.parentElement?.nextElementSibling?.textContent).toBe('TASK-43');
    expect(container.querySelectorAll('.lucide-folder-kanban')).toHaveLength(1);
    expect(button.querySelector('svg')?.style.color).toBe('rgb(16, 185, 129)');
    fireEvent.click(button);
    expect(mockOpenProject).toHaveBeenCalledTimes(1);
  });

  it('places a Project’s own icon only before its title', () => {
    mockPersistedTaskMetadata = {
      title: 'Sprint',
      ticketLabel: 'TASK-44',
      requestedByEmail: '',
      project: { id: 'project', name: 'Sprint', color: '#f59e0b', isSelf: true },
    };
    const { container, getByText, queryByRole } = render(
      <CompactChatHeader
        chat={{ sessionId: 'project-chat', agentId: 'agle', title: 'Sprint', participants: [] }}
      />
    );
    expect(getByText('Sprint').parentElement?.previousElementSibling?.getAttribute('aria-label')).toBe(
      'Project: Sprint'
    );
    expect(container.querySelectorAll('.lucide-folder-kanban')).toHaveLength(1);
    expect(queryByRole('button', { name: 'Open Project: Sprint' })).toBeNull();
  });

  it('shows the configured meeting icon in a compact standup header', () => {
    mockPersistedTaskMetadata={title:'Hourly Standup',ticketLabel:'TASK-45',requestedByEmail:'',icon:'meeting'};
    const {getByLabelText}=render(<CompactChatHeader chat={{sessionId:'standup',agentId:'milly',title:'Hourly Standup',participants:[]}} />);
    expect(getByLabelText('Meeting icon')).toBeTruthy();
  });

  it('omits Project icons and links when canonical metadata is unavailable', () => {
    const { container } = render(
      <CompactChatHeader
        chat={{
          sessionId: 'existing',
          agentId: 'agle',
          title: 'Repair Tasks',
          taskId: 'task',
          participants: [],
        }}
      />
    );
    expect(container.querySelectorAll('.lucide-folder-kanban')).toHaveLength(0);
  });

  it('replaces a reply projection with the authoritative task title after hydration', () => {
    const chat: MiniChatDescriptor = {
      sessionId: 'task-session-2568',
      agentId: 'mike',
      title: 'Mike replied',
      taskId: 'task-2568',
      participants: [{ id: 'mike', name: 'Mike' }],
    };
    const { getByText, queryByText, rerender } = render(<CompactChatHeader chat={chat} />);
    expect(getByText('Mike replied')).toBeTruthy();
    mockPersistedTaskMetadata = {
      title: 'Current team work',
      ticketLabel: '2568',
      requestedByEmail: 'allen@aglit.ai',
    };
    rerender(<CompactChatHeader chat={chat} />);
    expect(getByText('Current team work')).toBeTruthy();
    expect(queryByText('Mike replied')).toBeNull();
    expect(getByText('2568 • Mike')).toBeTruthy();
  });

  it.each([
    ['Legacy conversation', 'Legacy conversation'],
    ['   ', 'Mike'],
  ])('preserves the legacy fallback for title %j', (summaryTitle, expectedTitle) => {
    mockPersistedTaskMetadata = {
      title: '   ',
      ticketLabel: 'AGLI-44',
      requestedByEmail: 'allen@aglit.ai',
    };
    const { getByText } = render(
      <CompactChatHeader
        chat={{
          sessionId: 'legacy-session',
          agentId: 'mike',
          title: summaryTitle,
          participants: [{ id: 'mike', name: 'Mike' }],
        }}
      />
    );
    expect(getByText(expectedTitle).parentElement?.getAttribute('title')).toBe(expectedTitle);
    expect(getByText('AGLI-44 • Mike')).toBeTruthy();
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

  it.each(['reply', 'approval', 'input'] as const)(
    'limits %s attention styling to minimized chats, including after restore',
    attention => {
      mockPersistedTaskMetadata = {
        title: 'Review result',
        ticketLabel: 'TASK-43',
        requestedByEmail: '',
        project: { id: 'project', name: 'Sprint', color: '#10b981', isSelf: false },
      };
      const chat: MiniChatDescriptor = {
        sessionId: 'expanded',
        agentId: 'mike',
        title: 'Review result',
        participants: [{ id: 'mike', name: 'Mike' }],
      };
      const { container, getByRole, rerender } = render(
        <CompactChatHeader chat={chat} attention={attention} onMinimize={() => undefined} />
      );
      expect(container.querySelector('header')?.className).toContain('bg-white');
      expect(getByRole('button', { name: 'Minimize Review result' }).className).toContain(
        'text-neutral-600'
      );
      expect(container.querySelector('.lucide-folder-kanban')?.getAttribute('style')).toContain(
        'rgb(16, 185, 129)'
      );
      rerender(<CompactChatHeader chat={chat} attention={attention} onRestore={() => undefined} />);
      expect(container.querySelector('header')?.className).toContain('bg-neutral-950');
      rerender(
        <CompactChatHeader chat={chat} attention={attention} onMinimize={() => undefined} />
      );
      expect(container.querySelector('header')?.className).toContain('bg-white');
      rerender(<CompactChatHeader chat={chat} attention={null} onRestore={() => undefined} />);
      expect(container.querySelector('header')?.className).toContain('bg-white');
    }
  );

  it('uses the title as the settings trigger only while the chat is open', () => {
    const chat: MiniChatDescriptor = {
      sessionId: 'title-settings',
      agentId: 'mike',
      title: 'Review result',
      participants: [],
    };
    const { getByRole, queryByRole, rerender, container } = render(
      <CompactChatHeader chat={chat} onMinimize={() => undefined} />
    );
    expect(getByRole('button', { name: 'Chat settings' }).textContent).toBe('Review result');
    expect(container.querySelector('.lucide-settings')).toBeNull();
    rerender(<CompactChatHeader chat={chat} onRestore={() => undefined} />);
    expect(queryByRole('button', { name: 'Chat settings' })).toBeNull();
    expect(getByRole('button', { name: 'Restore Review result' })).toBeTruthy();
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

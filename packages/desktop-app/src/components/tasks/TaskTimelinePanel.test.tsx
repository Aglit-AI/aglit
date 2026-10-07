import type { P1ChatConversationSummary } from '@aglit-ai/types';
import { fireEvent, render, screen, within } from '@testing-library/react';

import { TaskTimelinePanel } from './TaskTimelinePanel';

let mockConversations: Record<string, { sessionContext?: unknown }> = {};
jest.mock('../../stores/sessionConversationStore', () => ({
  useSessionConversationStore: (selector: (state: unknown) => unknown) =>
    selector({ conversations: mockConversations }),
}));

const task = (id: string, cycleStartDate?: string, project = true) =>
  ({
    id,
    agentId: 'agent',
    agentName: 'Agent',
    status: 'completed',
    title: id,
    lastActivity: '2026-10-01T00:00:00Z',
    messageCount: 0,
    toolExecutionCount: 0,
    hasErrors: false,
    hasPendingApproval: false,
    sessionContext: {
      task: {
        cycleStartDate,
        status: 'active',
        percentageComplete: 50,
        projectReference: project
          ? { status: 'project', projectId: 'project', projectName: 'Project' }
          : { status: 'none' },
      },
      todoSummary: { total: 4, completed: 2 },
    },
  }) as P1ChatConversationSummary;

describe('TaskTimelinePanel', () => {
  beforeEach(() => {
    mockConversations = {};
  });
  const selected = task('Selected task', '2026-09-28');
  const backlog = task('Backlog task', undefined, false);
  const other = task('Other task', '2026-10-05');
  const props = {
    summaries: [selected, backlog, other],
    projects: [],
    organizeByProjects: true,
    cycleStartDate: '2026-09-28',
    days: [
      '2026-09-28',
      '2026-09-29',
      '2026-09-30',
      '2026-10-01',
      '2026-10-02',
      '2026-10-03',
      '2026-10-04',
    ],
    issueKeyBySummaryId: new Map<string, string>(),
    parentTaskLabels: new Map(),
    onOpenTask: jest.fn(),
    onOpenParentTask: jest.fn(),
    onChangeWeek: jest.fn(),
    onCurrentWeek: jest.fn(),
  };

  it('toggles grouping while retaining planning dates, backlog, progress and navigation', () => {
    const view = render(<TaskTimelinePanel {...props} />);
    const cycle = screen.getByLabelText('Selected planning cycle');
    expect(within(cycle).getByRole('heading', { name: 'Project' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'No Project' })).toBeTruthy();
    expect(screen.getAllByRole('progressbar')).toHaveLength(3);
    view.rerender(<TaskTimelinePanel {...props} organizeByProjects={false} />);
    expect(screen.queryByRole('heading', { name: 'Project' })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'No Project' })).toBeNull();
    expect(screen.getByText('Sep 28')).toBeTruthy();
    expect(screen.getByText('Week of 2026-10-05')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Backlog · No planning cycle' })).toBeTruthy();
    expect(screen.getAllByRole('progressbar')).toHaveLength(3);
    fireEvent.click(screen.getByRole('button', { name: 'Selected task' }));
    expect(props.onOpenTask).toHaveBeenCalledWith(selected);
    fireEvent.click(screen.getByRole('button', { name: 'Next planning week' }));
    expect(props.onChangeWeek).toHaveBeenCalledWith(1);
  });

  it('renders conversation checklist metadata without inventing acceptance progress', () => {
    const summary = {
      ...backlog,
      sessionContext: { task: { status: 'active', projectReference: { status: 'none' } } },
    } as P1ChatConversationSummary;
    const view = render(<TaskTimelinePanel {...props} summaries={[summary]} />);
    expect(screen.getByText('Progress unavailable')).toBeTruthy();
    expect(screen.queryByRole('progressbar')).toBeNull();

    mockConversations[summary.id] = {
      sessionContext: { todoSummary: { total: 6, completed: 2, cancelled: 1 } },
    };
    view.rerender(<TaskTimelinePanel {...props} summaries={[summary]} />);
    expect(screen.getByText('Checklist: 3/6 resolved')).toBeTruthy();
    expect(screen.getByText('Progress unavailable')).toBeTruthy();
    expect(screen.queryByRole('progressbar')).toBeNull();

    mockConversations = {};
    view.rerender(<TaskTimelinePanel {...props} summaries={[summary]} />);
    expect(screen.getByText('Progress unavailable')).toBeTruthy();
    expect(screen.queryByRole('progressbar')).toBeNull();
  });

  it('opens known Project headings across planning sections without opening a task', () => {
    const onOpenParentTask = jest.fn();
    const onOpenTask = jest.fn();
    render(
      <TaskTimelinePanel
        {...props}
        projects={[{ id: 'project', name: 'Project' }]}
        onOpenParentTask={onOpenParentTask}
        onOpenTask={onOpenTask}
      />
    );
    const headings = screen.getAllByRole('button', { name: 'Open Project chat: Project' });
    expect(headings).toHaveLength(2);
    headings.forEach(heading => fireEvent.click(heading));
    expect(onOpenParentTask.mock.calls).toEqual([['project'], ['project']]);
    expect(onOpenTask).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Open Project chat: No Project' })).toBeNull();
  });

  it('keeps unresolved Project headings inert until their authorized record arrives', () => {
    render(<TaskTimelinePanel {...props} />);
    expect(screen.queryByRole('button', { name: 'Open Project chat: Project' })).toBeNull();
  });
});

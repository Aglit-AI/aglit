import type { P1ChatConversationSummary } from '@aglit-ai/types';
import { fireEvent, render, screen } from '@testing-library/react';

import { TaskCompactMetadata } from './TaskCompactMetadata';

const task = (projectReference?: object): P1ChatConversationSummary =>
  ({
    id: 'child',
    agentId: 'agent',
    agentName: 'Agent',
    status: 'completed',
    title: 'Child',
    lastActivity: '2026-10-01T00:00:00Z',
    messageCount: 0,
    toolExecutionCount: 0,
    hasErrors: false,
    hasPendingApproval: false,
    sessionContext: {
      task: {
        parentTaskId: 'alias',
        projectReference,
        requestedByEmail: 'requester@example.com',
        latestRunStatus: 'running',
        percentageComplete: 50,
      },
      todoSummary: { total: 4, completed: 2 },
    },
  }) as P1ChatConversationSummary;

describe('TaskCompactMetadata', () => {
  it.each(['No Project', 'Project unavailable', 'Project loading'])(
    'preserves a canonical Project actually named %s',
    projectName => {
      const open = jest.fn();
      render(
        <TaskCompactMetadata
          summary={task({ status: 'project', projectId: 'project', projectName })}
          onOpenParentTask={open}
        />
      );
      fireEvent.click(screen.getByRole('button', { name: projectName }));
      expect(open).toHaveBeenCalledWith('project');
    }
  );
  it('keeps category and Project metadata neutral without redundant category icons', () => {
    const record = task({
      status: 'project',
      projectId: 'project',
      projectName: 'Actual Project',
      projectColor: '#f43f5e',
    });
    (record.sessionContext as unknown as { task: { categories: string[] } }).task.categories = [
      'quality',
    ];
    render(<TaskCompactMetadata summary={record} />);
    const category = screen.getByText('quality').parentElement!;
    const project = screen.getByText('Actual Project').parentElement!;
    for (const pill of [category, project]) {
      expect(pill.style.backgroundColor).toBe('');
      expect(pill.style.color).toBe('');
      expect(pill.className).toContain('bg-white');
    }
    expect(category.querySelector('svg')).toBeNull();
    expect(project.querySelector('svg')).toBeTruthy();
    expect(project.querySelector('svg')?.style.color).toBe('');
  });
  it('shows an ordinary parent and one Project pill with separate existing-chat targets', () => {
    const onOpenParentTask = jest.fn();
    render(
      <TaskCompactMetadata
        summary={task({
          status: 'project',
          parentKind: 'task',
          parentId: 'parent',
          projectId: 'project',
          projectName: 'Actual Project',
        })}
        project={{ name: 'Stale label', color: '#000000' }}
        parentTaskLabels={new Map([['parent', { name: 'Parent task' }]])}
        onOpenParentTask={onOpenParentTask}
        showStatus={false}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Open parent task: Parent task' }));
    fireEvent.click(screen.getByRole('button', { name: 'Actual Project' }));
    expect(onOpenParentTask.mock.calls).toEqual([['parent'], ['project']]);
    expect(screen.queryByText('Stale label')).toBeNull();
    expect(screen.queryByText('In Progress')).toBeNull();
    expect(screen.getByText('requester@example.com')).toBeTruthy();
    expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('50');
  });

  it('omits unavailable Project filler from normal cards', () => {
    render(
      <TaskCompactMetadata summary={task({ status: 'unavailable' })} onOpenParentTask={jest.fn()} />
    );
    expect(screen.queryByText('Project unavailable')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Project unavailable' })).toBeNull();
  });

  it('keeps missing progress quiet even with completed mutable checklist counts', () => {
    const record = task({ status: 'none' });
    const context = record.sessionContext as unknown as {
      task: Record<string, unknown>;
      todoSummary: object;
    };
    context.task.percentageComplete = null;
    context.task.progress = { reason: 'original_acceptance_scope_unavailable' };
    context.todoSummary = { total: 4, completed: 4 };
    render(<TaskCompactMetadata summary={record} onOpenParentTask={jest.fn()} />);
    expect(screen.queryByRole('progressbar')).toBeNull();
    expect(screen.queryByText(/unavailable|Checklist:/)).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('restrains long Project and label metadata without losing the canonical target', () => {
    const name = 'A very long Project name '.repeat(8);
    const record = task({ status: 'project', projectId: 'project', projectName: name });
    (record.sessionContext as unknown as { task: Record<string, unknown> }).task.categories = [
      'one',
      'two',
      'three',
      'four',
    ];
    (record.sessionContext as unknown as { task: Record<string, unknown> }).task.priority = 'p1';
    const open = jest.fn();
    render(<TaskCompactMetadata summary={record} onOpenParentTask={open} />);
    fireEvent.click(screen.getByRole('button', { name: name.trim() }));
    expect(open).toHaveBeenCalledWith('project');
    expect(screen.getByText('+2').title).toBe('three, four');
    expect(screen.queryByText('three')).toBeNull();
    expect(screen.getByText('P1')).toBeTruthy();
    expect(screen.getByText('50%')).toBeTruthy();
    expect(screen.queryByText(/Checklist:/)).toBeNull();
  });

  it('uses explicit no-Project ancestry even when a stale Project label was supplied', () => {
    render(
      <TaskCompactMetadata
        summary={task({ status: 'none', parentKind: 'task', parentId: 'parent' })}
        project={{ name: 'Stale label', color: '#000000' }}
        parentTaskLabels={new Map([['parent', { name: 'Parent task' }]])}
        onOpenParentTask={jest.fn()}
      />
    );
    expect(screen.getByRole('button', { name: 'Open parent task: Parent task' })).toBeTruthy();
    expect(screen.queryByText('Stale label')).toBeNull();
  });
});

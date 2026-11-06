import { useState } from 'react';

import type { P1ChatConversationSummary } from '@aglit-ai/types';

import { TaskBoardPanel } from '../components/tasks/TaskBoardPanel';
import { TaskListPanel } from '../components/tasks/TaskListPanel';

const taskCases = [
  {
    id: 'preview-cycleless',
    title: 'Review delivery recovery',
    preview: 'Ready for the manager to review',
    status: 'active',
    sessionContext: {
      task: {
        id: 'preview-cycleless',
        status: 'active',
        categories: ['Unscheduled'],
        requestedByEmail: 'team@example.com',
      },
    },
  },
  {
    id: 'preview-current',
    title: 'Check recurring delivery',
    preview: 'Hourly status report is running',
    status: 'active',
    sessionContext: {
      task: {
        id: 'preview-current',
        status: 'active',
        latestRunStatus: 'running',
        parentTaskId: 'preview-project',
        categories: ['Current cycle'],
        trigger: [{ type: 'time', frequency: 'hourly' }],
      },
    },
  },
  {
    id: 'preview-other',
    title: 'Publish next cycle plan',
    preview: 'Waiting for an earlier task',
    status: 'paused',
    sessionContext: {
      task: {
        id: 'preview-other',
        status: 'paused',
        categories: ['Other cycle'],
        blockedByTaskIds: ['preview-current'],
      },
    },
  },
].map((taskCase, index) => ({
  employeeId: 'preview-agent',
  agentName: 'Preview Agent',
  lastActivity: new Date(Date.UTC(2026, 8, 30, 12, index)).toISOString(),
  messageCount: 1,
  toolExecutionCount: 0,
  hasErrors: false,
  ...taskCase,
})) as P1ChatConversationSummary[];

export default function TaskStatesPreview() {
  const [compactRows, setCompactRows] = useState(true);
  const [view, setView] = useState<'list' | 'grid'>('list');

  return (
    <div className="space-y-3">
      <div className="flex gap-2">
        <button
          type="button"
          className="rounded-md border border-slate-600 px-3 py-1.5 text-xs text-slate-200 hover:bg-slate-800"
          onClick={() => setView(current => current === 'list' ? 'grid' : 'list')}
        >
          {view === 'list' ? 'Show recurring grid' : 'Show compact list'}
        </button>
        {view === 'list' ? (
          <button
            type="button"
            className="rounded-md border border-slate-600 px-3 py-1.5 text-xs text-slate-200 hover:bg-slate-800"
            onClick={() => setCompactRows(value => !value)}
          >
            {compactRows ? 'Show detailed rows and trigger labels' : 'Show compact cards'}
          </button>
        ) : null}
      </div>
      <div className="overflow-hidden rounded-lg bg-white">
        {view === 'list' ? (
          <TaskListPanel
            summaries={taskCases}
            compactRows={compactRows}
            issuePrefix="PREVIEW"
            projectLabels={
              new Map([['preview-project', { name: 'Delivery recovery', color: '#0284c7' }]])
            }
            onRunTask={() => undefined}
          />
        ) : (
          <TaskBoardPanel
            summaries={taskCases}
            issuePrefix="PREVIEW"
            includeRecurringColumn
            compactCards
            showHeader={false}
            onRunTask={() => undefined}
          />
        )}
      </div>
    </div>
  );
}
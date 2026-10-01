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
        parentTaskId: 'preview-project',
        categories: ['Unscheduled'],
        requestedByEmail: 'team@example.com',
      },
    },
  },
  {
    id: 'preview-in-progress',
    title: 'Stabilize component hot reload',
    preview: 'Checking isolated previews without restarting the app',
    status: 'active',
    sessionContext: {
      task: {
        id: 'preview-in-progress',
        status: 'active',
        latestRunStatus: 'running',
        priority: 'p2',
        parentTaskId: 'preview-project',
        categories: ['Current cycle'],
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
        priority: 'p1',
        parentTaskId: 'preview-project',
        categories: ['Current cycle', 'design-review'],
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
        parentTaskId: 'preview-project',
        categories: ['Other cycle'],
        blockedByTaskIds: ['preview-current'],
      },
    },
  },
  {
    id: 'preview-completed',
    title: 'Verify preview cold start',
    preview: 'Isolated renderer opens without the full app stack',
    status: 'completed',
    sessionContext: {
      task: {
        id: 'preview-completed',
        status: 'completed',
        latestRunStatus: 'completed',
        parentTaskId: 'preview-project',
        categories: ['Current cycle'],
      },
    },
  },
].map((taskCase, index) => ({
  agentId: 'preview-agent',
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
  const [narrow, setNarrow] = useState(false);
  const projectLabel = {
    name: 'Long-running delivery recovery and planning across multiple engineering teams',
    color: '#0284c7',
  };

  return (
    <div className={`space-y-3 ${narrow ? 'max-w-[360px]' : ''}`}>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className="rounded-md border border-slate-600 px-3 py-1.5 text-xs text-slate-200 hover:bg-slate-800"
          onClick={() => setNarrow(value => !value)}
        >
          {narrow ? 'Show wide layout' : 'Show narrow layout'}
        </button>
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
              new Map([['preview-project', projectLabel]])
            }
            onRunTask={() => undefined}
          />
        ) : (
          <TaskBoardPanel
            summaries={taskCases}
            issuePrefix="PREVIEW"
            includeRecurringColumn
            compactCards
            projectLabel={projectLabel}
            showHeader={false}
            onRunTask={() => undefined}
          />
        )}
      </div>
    </div>
  );
}

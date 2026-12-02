import { useState } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import type { P1ChatConversationSummary } from '@aglit-ai/types';

import { ApprovalOversightDialog } from '../components/ApprovalOversightDialog';
import { TaskBoardPanel } from '../components/tasks/TaskBoardPanel';
import { TaskFilterPanel } from '../components/tasks/TaskFilterPanel';
import { TaskListPanel } from '../components/tasks/TaskListPanel';
import { TaskTimelinePanel } from '../components/tasks/TaskTimelinePanel';
import { shiftCalendarWeek, timelineDayKey } from '../components/tasks/taskTimelineDate';
import type { TaskStatusBucket } from '../components/tasks/taskStatus';

const previewWeek = '2026-09-28';
const previewColumns: { id: TaskStatusBucket; label: string }[] = [
  { id: 'draft', label: 'Backlog' }, { id: 'active', label: 'In Progress' },
  { id: 'paused', label: 'Needs Attention' }, { id: 'ready_for_review', label: 'Ready for review' },
  { id: 'completed', label: 'Completed' }, { id: 'cancelled', label: 'Cancelled' },
];
const previewQueryClient = new QueryClient();
previewQueryClient.setQueryData(['stuck-employee-destinations', 'preview-device', 'preview-agent', 'preview-review'],
  [['preview-receiver', { name: 'Preview Employee', deviceId: 'preview-receiver-device' }]]);

const taskCases = [
  {
    id: 'preview-review',
    title: 'Review delivery recovery',
    preview: 'Ready for the manager to review',
    status: 'active',
    sessionContext: {
      task: {
        id: 'preview-review',
        status: 'ready_for_review',
        categories: ['Review'],
        workDays: ['2026-09-28', '2026-09-29', '2026-10-01'],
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
        categories: ['Recurring'],
        workDays: ['2026-09-29'],
        trigger: [{ type: 'time', frequency: 'hourly' }],
      },
    },
  },
  {
    id: 'preview-other',
    title: 'Publish delivery plan',
    preview: 'Waiting for an earlier task',
    status: 'paused',
    sessionContext: {
      task: {
        id: 'preview-other',
        status: 'paused',
        categories: ['Delivery'],
        workDays: ['2026-10-02'],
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
})) as (P1ChatConversationSummary & { sessionContext: { task: { status: string } } })[];

export default function TaskStatesPreview() {
  const [summaries, setSummaries] = useState(taskCases);
  const [compactRows, setCompactRows] = useState(true);
  const [view, setView] = useState<'list' | 'grid' | 'calendar'>('list');
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [columns, setColumns] = useState<TaskStatusBucket[] | undefined>();
  const [range, setRange] = useState<{ from: string; to: string } | undefined>();
  const [participants, setParticipants] = useState<'mine' | 'all'>('all');
  const [teamId, setTeamId] = useState('all');
  const [tag, setTag] = useState('all');
  const [filterEmployee, setFilterEmployee] = useState('all');
  const [filterModel, setFilterModel] = useState('all');
  const [week, setWeek] = useState(previewWeek);
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const days = Array.from({ length: 7 }, (_, offset) => {
    const date = new Date(`${week}T12:00:00`);
    date.setDate(date.getDate() + offset);
    return timelineDayKey(date.toISOString())!;
  });

  return (
    <div className="space-y-3">
      <div className="relative flex w-full min-w-0 flex-wrap items-center gap-2">
        <button type="button" className="rounded-md border border-slate-600 px-3 py-1.5 text-xs"
          aria-expanded={filtersOpen} aria-controls="task-filters" onClick={() => setFiltersOpen(open => !open)}>
          Filter tasks
        </button>
        <TaskFilterPanel open={filtersOpen} columns={columns ?? previewColumns.map(option => option.id)}
          columnOptions={previewColumns} from={range?.from ?? '2026-09-28'} to={range?.to ?? '2026-10-04'}
          rangeIsDefault={!range} participants={participants} teamId={teamId} tag={tag}
          employeeId={filterEmployee} model={filterModel} employees={[]} models={[]}
          onEmployeeChange={setFilterEmployee} onModelChange={setFilterModel}
          teams={[{ id: 'delivery', name: 'Delivery QA' }]} tags={['Review', 'Recurring', 'Delivery']}
          onColumnsChange={setColumns} onRangeChange={setRange} onParticipantsChange={setParticipants} onTeamChange={setTeamId} onTagChange={setTag}
          onClose={() => setFiltersOpen(false)} />
        <button
          type="button"
          className="rounded-md border border-slate-600 px-3 py-1.5 text-xs text-slate-200 hover:bg-slate-800"
          onClick={() => setView(current => current === 'list' ? 'grid' : 'list')}
        >
          {view === 'list' ? 'Show recurring grid' : 'Show compact list'}
        </button>
        <button type="button" className="rounded-md border border-slate-600 px-3 py-1.5 text-xs"
          aria-pressed={view === 'calendar'} onClick={() => setView('calendar')}>Calendar view</button>
        <button type="button" className="rounded-md border border-slate-600 px-3 py-1.5 text-xs"
          onClick={() => setNotificationsOpen(true)}>Notifications</button>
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
            summaries={summaries}
            compactRows={compactRows}
            issuePrefix="PREVIEW"
            parentTaskLabels={
              new Map([['preview-project', { name: 'Delivery recovery', color: '#0284c7' }]])
            }
            onRunTask={() => undefined}
          />
        ) : view === 'calendar' ? (
          <TaskTimelinePanel summaries={summaries} days={days} issueKeyBySummaryId={new Map()}
            parentTaskLabels={new Map()} onOpenTask={() => undefined} onOpenParentTask={() => undefined}
            onChangeWeek={offset => setWeek(current => shiftCalendarWeek(current, offset))} onCurrentWeek={() => setWeek(previewWeek)} />
        ) : (
          <TaskBoardPanel
            summaries={summaries}
            issuePrefix="PREVIEW"
            compactCards
            onMoveTask={async (summary, _source, destination) => {
              setSummaries(previous => previous.map(item => item.id !== summary.id ? item : {
                ...item, sessionContext: { ...item.sessionContext, task: { ...item.sessionContext?.task, status: destination } },
              }));
            }}
            showHeader={false}
            onRunTask={() => undefined}
          />
        )}
      </div>
      {notificationsOpen ? (
        <QueryClientProvider client={previewQueryClient}>
          <ApprovalOversightDialog isOpen onClose={() => setNotificationsOpen(false)} items={[]}
            reviewChats={[{ deviceId: 'preview-device', employeeId: 'preview-agent', sessionId: 'preview-review',
              taskId: 'preview-review', taskName: 'Review delivery recovery', ticketId: 'PREVIEW-1' }]}
            todoChats={[{ deviceId: 'preview-device', employeeId: 'preview-agent', sessionId: 'preview-other',
              taskId: 'preview-other', taskName: 'Publish delivery plan', ticketId: 'PREVIEW-3', openTodoCount: 3 }]}
            onDecision={() => Promise.reject(new Error('Preview does not run approvals.'))} onResolved={() => undefined} />
        </QueryClientProvider>
      ) : null}
    </div>
  );
}
import { useState } from 'react';

import type { P1ChatConversationSummary } from '@aglit-ai/types';
import { Filter, Search } from 'lucide-react';

import { TaskSprintFilter } from '../components/tasks/TaskSprintFilter';
import { matchesTaskCycle } from '../components/tasks/taskCycleFilter';
import { planningCycleDate, shiftPlanningCycle } from '../components/tasks/taskTimelineDate';
import { DEFAULT_TASK_FILTER, taskFilterScopeKey } from '../stores/taskFilterPreference';
import { useTasksSurfaceStore } from '../stores/tasksSurfaceStore';

// Local component acceptance only: deterministic content, no backend/auth/runtime claims.
const current = planningCycleDate(new Date());
const previous = shiftPlanningCycle(current, -1);
const next = shiftPlanningCycle(current, 1);
const cases = [
  { id: 'current', title: 'Review current sprint delivery', cycleStartDate: current },
  { id: 'cycleless', title: 'Triage unscheduled feedback' },
  { id: 'past', title: 'Review previous sprint outcome', cycleStartDate: previous },
  {
    id: 'worked',
    title: 'Continue earlier sprint work',
    cycleStartDate: previous,
    workedCycleStartDates: [current],
  },
  { id: 'future', title: 'Prepare next sprint', cycleStartDate: next },
].map((entry, index) => ({
  id: entry.id,
  title: entry.title,
  preview: 'Local component acceptance sample',
  employeeId: 'preview-agent',
  agentName: 'Preview Agent',
  lastActivity: new Date().toISOString(),
  messageCount: 1,
  toolExecutionCount: 0,
  hasErrors: false,
  status: 'active',
  sessionContext: {
    task: {
      ...entry,
      name: entry.title,
      status: 'active',
      sequence: {},
      sequenceNumber: index + 1,
    },
  },
})) as P1ChatConversationSummary[];

export default function TaskSprintPreview() {
  const [email, setEmail] = useState('reviewer-one@example.com');
  const scope = taskFilterScopeKey(email, 'sprint-component-preview')!;
  const filter = useTasksSurfaceStore(state => state.filtersByScope[scope] ?? DEFAULT_TASK_FILTER);
  const setFilter = useTasksSurfaceStore(state => state.setCycleFilter);
  const [view, setView] = useState<'list' | 'board' | 'timeline'>('list');
  const [search, setSearch] = useState('');
  const [open, setOpen] = useState(true);
  const summaries = cases.filter(
    summary =>
      summary.title.toLowerCase().includes(search.toLowerCase()) &&
      matchesTaskCycle(
        (summary.sessionContext as { task: Record<string, unknown> }).task,
        filter,
        current
      )
  );
  return (
    <main className="min-h-screen bg-neutral-50 p-6 text-neutral-900">
      <div className="mx-auto max-w-6xl space-y-5">
        <p className="text-xs text-neutral-500">
          Local Tasks sprint component acceptance · sample content
        </p>
        <div className="flex flex-wrap items-center justify-between gap-4">
          <h1 className="text-3xl font-semibold">Tasks</h1>
          <div className="flex flex-wrap items-center gap-2">
            <label className="inline-flex h-10 items-center gap-2 rounded-lg border bg-white px-3">
              <Search className="h-4 w-4 text-neutral-500" />
              <input
                aria-label="Search tasks"
                placeholder="Search tasks"
                value={search}
                onChange={event => setSearch(event.target.value)}
                className="bg-transparent text-sm outline-none"
              />
            </label>
            <button
              aria-label="Filter tasks"
              aria-expanded={open}
              onClick={() => setOpen(!open)}
              className="h-10 rounded-lg border bg-neutral-950 px-3 text-white"
            >
              <Filter className="h-4 w-4" />
            </button>
            <nav aria-label="Task views" className="flex rounded-lg border bg-white p-1">
              {(['list', 'board', 'timeline'] as const).map(nextView => (
                <button
                  key={nextView}
                  onClick={() => setView(nextView)}
                  aria-pressed={view === nextView}
                  className={`rounded-md px-3 py-1.5 text-sm capitalize ${view === nextView ? 'bg-neutral-950 text-white' : ''}`}
                >
                  {nextView}
                </button>
              ))}
            </nav>
          </div>
        </div>
        {open ? (
          <section
            aria-label="Task filters"
            className="flex flex-wrap items-center gap-5 rounded-lg border bg-white p-4"
          >
            <TaskSprintFilter
              filter={filter}
              currentCycleStartDate={current}
              availableCycleStartDates={[current, previous, next]}
              onChange={update => setFilter(scope, update)}
            />
          </section>
        ) : null}
        <div className="flex flex-wrap items-center justify-between gap-3 text-xs text-neutral-500">
          <span>{summaries.length} matching tasks · same collection in all views</span>
          <label>
            Preview user{' '}
            <select
              aria-label="Preview user"
              value={email}
              onChange={event => setEmail(event.target.value)}
              className="ml-2 rounded border bg-white p-1 text-neutral-800"
            >
              <option value="reviewer-one@example.com">Reviewer one</option>
              <option value="reviewer-two@example.com">Reviewer two</option>
            </select>
          </label>
        </div>
        <section className="rounded-xl border bg-white p-4">
          <p className="mb-4 text-xs text-neutral-500">{view} selection · filter component sample results (not full task panels)</p>
          {summaries.map(summary => <div key={summary.id} className="border-b py-4 text-sm">{summary.title}</div>)}
        </section>
      </div>
    </main>
  );
}

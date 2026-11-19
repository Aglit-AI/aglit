import type { P1ChatConversationSummary } from '@aglit-ai/types';

import { useSessionConversationStore } from '../../stores/sessionConversationStore';
import { VirtualList } from '../shared/VirtualList';
import { TaskCardDetails } from './TaskCardDetails';
import { type ParentTaskLabel, TaskCompactMetadata } from './TaskCompactMetadata';
import { TaskProjectHeading } from './TaskProjectHeading';
import { groupTasksByProject } from './taskProjectGrouping';
import { getTaskStatusBucket } from './taskStatus';

type Summary = P1ChatConversationSummary;
type Props = {
  summaries: Summary[];
  projects: { id: string; name: string; projectColor?: string }[];
  organizeByProjects: boolean;
  cycleStartDate: string;
  days: string[];
  loading?: boolean;
  issueKeyBySummaryId: Map<string, string>;
  parentTaskLabels: Map<string, ParentTaskLabel>;
  onOpenTask: (summary: Summary) => void;
  onOpenParentTask: (id: string) => void;
  onChangeWeek: (weeks: number) => void;
  onCurrentWeek: () => void;
};

function cycleOf(summary: Summary): string | undefined {
  const task = (summary.sessionContext as { task?: { cycleStartDate?: string } })?.task;
  return task?.cycleStartDate?.trim() || undefined;
}

const statusLabel = (summary: Summary) =>
  ({
    draft: 'Not Started',
    active: 'In Progress',
    paused: 'Paused',
    completed: 'Completed',
  })[getTaskStatusBucket(summary)];

export function TaskTimelinePanel(props: Props) {
  const { summaries, projects, organizeByProjects, cycleStartDate, days, onOpenTask } = props;
  const conversations = useSessionConversationStore(state => state.conversations);
  const selected = summaries.filter(summary => cycleOf(summary) === cycleStartDate);
  const other = summaries.filter(
    summary => cycleOf(summary) && cycleOf(summary) !== cycleStartDate
  );
  const backlog = summaries.filter(summary => !cycleOf(summary));
  const groupsFor = (tasks: Summary[]) => groupTasksByProject(tasks, projects, organizeByProjects);

  const metadata = (summary: Summary) => {
    const group = groupTasksByProject([summary], projects, true)[0];
    return (
      <>
        <TaskCompactMetadata
          summary={summary}
          conversation={conversations[summary.id]}
          progressLoading={props.loading}
          issueKey={props.issueKeyBySummaryId.get(summary.id)}
          project={
            group && group.id !== 'unassigned'
              ? { name: group.name, color: group.color }
              : undefined
          }
          parentTaskLabels={props.parentTaskLabels}
          onOpenParentTask={props.onOpenParentTask}
        />
      </>
    );
  };

  const cards = (tasks: Summary[], showCycle: boolean) =>
    groupsFor(tasks).map(group => (
      <section
        key={group.id}
        className="mb-4 min-w-0"
        aria-label={organizeByProjects ? `${group.name} tasks` : undefined}
      >
        {organizeByProjects ? (
          <TaskProjectHeading
            name={group.name}
            color={group.color}
            count={group.summaries.length}
            onOpen={
              projects.some(project => project.id === group.id)
                ? () => props.onOpenParentTask(group.id)
                : undefined
            }
          />
        ) : null}
        <VirtualList items={group.summaries} itemKey={summary => summary.id} estimatedHeight={220}
          minColumnWidth={280} gap={8}>
          {summary => (
            <div
              key={summary.id}
              className="min-w-0 rounded-lg border border-neutral-200 bg-neutral-50 p-3"
            >
              <button
                type="button"
                onClick={() => onOpenTask(summary)}
                className="block w-full text-left hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-900/10"
              >
                <span className="block break-words text-sm font-semibold text-neutral-900">
                  {summary.title}
                </span>
                {showCycle ? (
                  <span className="text-xs text-neutral-600">Week of {cycleOf(summary)}</span>
                ) : null}
              </button>
              <TaskCardDetails summary={summary} />
              {metadata(summary)}
            </div>
          )}
        </VirtualList>
      </section>
    ));

  return (
    <div
      className="h-full overflow-y-auto rounded-xl border border-neutral-200 bg-white p-3 sm:p-5"
      aria-label="Task timeline"
    >
      {summaries.length === 0 ? (
        <p className="text-sm text-neutral-500">
          {props.loading ? 'Loading tasks' : 'No tasks to display.'}
        </p>
      ) : null}
      <div className="mb-5" aria-label="Selected planning cycle">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-neutral-700">
            Sprint · {days[0]} – {days[days.length - 1]}
          </h2>
          <div className="flex gap-2 text-xs">
            <button
              type="button"
              onClick={() => props.onChangeWeek(-1)}
              aria-label="Previous planning week"
              className="rounded border border-neutral-200 px-2 py-1 hover:bg-neutral-50"
            >
              Previous
            </button>
            <button
              type="button"
              onClick={props.onCurrentWeek}
              aria-label="Current planning week"
              className="rounded border border-neutral-200 px-2 py-1 hover:bg-neutral-50"
            >
              Current
            </button>
            <button
              type="button"
              onClick={() => props.onChangeWeek(1)}
              aria-label="Next planning week"
              className="rounded border border-neutral-200 px-2 py-1 hover:bg-neutral-50"
            >
              Next
            </button>
          </div>
        </div>
        <div className="overflow-x-auto rounded-lg border border-neutral-200">
          <div style={{ minWidth: `${256 + days.length * 112}px` }}>
            <div className="flex border-b border-neutral-200 bg-neutral-50 text-xs font-semibold text-neutral-600">
              <span className="w-64 shrink-0 border-r border-neutral-200 px-3 py-2">
                {organizeByProjects ? 'Project / task' : 'Task'}
              </span>
              <div
                className="grid flex-1"
                style={{ gridTemplateColumns: `repeat(${days.length}, minmax(112px, 1fr))` }}
              >
                {days.map(day => (
                  <span key={day} className="border-r border-neutral-200 px-2 py-2 text-center">
                    {new Date(`${day}T12:00:00`).toLocaleDateString(undefined, {
                      month: 'short',
                      day: 'numeric',
                    })}
                  </span>
                ))}
              </div>
            </div>
            {groupsFor(selected).map(group => (
              <section
                key={group.id}
                aria-label={organizeByProjects ? `${group.name} tasks` : undefined}
              >
                {organizeByProjects ? (
                  <div className="px-3 pt-3">
                    <TaskProjectHeading
                      name={group.name}
                      color={group.color}
                      count={group.summaries.length}
                      onOpen={
                        projects.some(project => project.id === group.id)
                          ? () => props.onOpenParentTask(group.id)
                          : undefined
                      }
                    />
                  </div>
                ) : null}
                <VirtualList items={group.summaries} itemKey={summary => summary.id} estimatedHeight={160}>
                {summary => {
                  const project = groupTasksByProject([summary], projects, true)[0];
                  return (
                    <div
                      key={summary.id}
                      className="flex border-b border-neutral-100 text-sm last:border-b-0"
                    >
                      <div className="w-64 shrink-0 border-r border-neutral-200 px-3 py-2">
                        <button
                          type="button"
                          onClick={() => onOpenTask(summary)}
                          className="block w-full text-left hover:underline"
                          title={summary.title}
                        >
                          <span className="block break-words font-semibold text-neutral-900">
                            {summary.title}
                          </span>
                        </button>
                        <TaskCardDetails summary={summary} />
                        {metadata(summary)}
                      </div>
                      <div
                        className="grid flex-1"
                        style={{
                          gridTemplateColumns: `repeat(${days.length}, minmax(112px, 1fr))`,
                        }}
                      >
                        <div
                          className="flex min-h-14 items-center px-2"
                          style={{ gridColumn: '1 / -1' }}
                        >
                          <button
                            type="button"
                            onClick={() => onOpenTask(summary)}
                            className="w-full rounded-md px-3 py-1.5 text-left text-xs font-semibold text-white shadow-sm hover:opacity-85"
                            style={{
                              backgroundColor:
                                project?.id === 'unassigned' ? '#6366f1' : project?.color,
                            }}
                            aria-label={`Open ${summary.title}, planned for week of ${cycleStartDate}`}
                          >
                            {statusLabel(summary)}
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                }}
                </VirtualList>
              </section>
            ))}
          </div>
        </div>
      </div>
      {other.length ? (
        <section aria-label="Other planning cycles" className="mb-5">
          <h2 className="mb-2 text-sm font-semibold text-neutral-700">Other cycles</h2>
          {cards(other, true)}
        </section>
      ) : null}
      {backlog.length ? (
        <section aria-label="Backlog tasks">
          <h2 className="mb-2 text-sm font-semibold text-neutral-700">
            Backlog · No planning cycle
          </h2>
          {cards(backlog, false)}
        </section>
      ) : null}
    </div>
  );
}

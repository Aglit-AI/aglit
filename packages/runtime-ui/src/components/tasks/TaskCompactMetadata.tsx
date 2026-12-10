import { useEffect, useRef, useState, type ReactNode } from 'react';

import type { P1ChatConversationSummary, SessionModelUsage } from '@aglit-ai/types';
import { AlertTriangle, Bot, Box, CircleDot, Clock3, Database, FileText, ListChecks, ThumbsDown, ThumbsUp, UserRound } from 'lucide-react';

import { ChatParticipantAvatar } from '../chat/shared/ChatParticipantAvatar';
import { HoverScrollTitle } from '../chat/shared/HoverScrollTitle';
import { formatUsageCost } from '../chat/shared/UsageSummary';
import { isModelCostVisible } from '../../config/modelCostVisibility';
import { HorizontalScrollbar } from '../shared/HorizontalScrollbar';
import { TaskChecklistProgress } from './TaskChecklistProgress';
import { getTaskDisplayCategories } from './taskDisplayCategories';
import { getTaskPriority } from './taskMetadata';
import { getTaskExecution, getTaskExecutionLabel } from './taskStatus';

export type ParentTaskLabel = { name: string; color?: string };

const TASK_METADATA_PILL_CLASS =
  'inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-full border border-neutral-200 bg-white px-2 py-0.5 text-[10px] font-medium leading-[14px] text-neutral-700';

const tokenCount = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 });

function TaskTagRow({ children }: { children: ReactNode }) {
  const viewport = useRef<HTMLDivElement>(null);
  const [hiddenCount, setHiddenCount] = useState(0);
  useEffect(() => {
    const list = viewport.current;
    const tags = list?.firstElementChild;
    if (!list || !tags) return;
    const measure = () => {
      if (list.scrollLeft + list.clientWidth >= list.scrollWidth - 1) {
        setHiddenCount(0);
        return;
      }
      const right = list.getBoundingClientRect().right - 34;
      setHiddenCount(Array.from(tags.children).filter(tag => tag.getBoundingClientRect().right > right).length);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(list);
    observer.observe(tags);
    list.addEventListener('scroll', measure, { passive: true });
    measure();
    return () => {
      observer.disconnect();
      list.removeEventListener('scroll', measure);
    };
  }, [children]);

  return (
    <div className="group/scrollbar relative min-w-0 [&>.aglit-horizontal-scrollbar]:absolute [&>.aglit-horizontal-scrollbar]:top-full [&>.aglit-horizontal-scrollbar]:z-10 [&>.aglit-horizontal-scrollbar]:disabled:hidden [&:focus-within>.aglit-horizontal-scrollbar]:not-disabled:opacity-100 [&:hover>.aglit-horizontal-scrollbar]:not-disabled:opacity-100" data-task-tag-row>
      <div ref={viewport} className="overflow-x-auto overflow-y-hidden [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        <div className="flex w-max items-center gap-1.5">{children}</div>
      </div>
      {hiddenCount ? (
        <button type="button" className="absolute right-0 top-0 min-w-8 rounded-full border border-neutral-200 bg-neutral-100 px-1.5 py-0.5 text-[11px] font-medium dark:border-neutral-600 dark:bg-neutral-800"
          aria-label={`Show ${hiddenCount} more tags`}
          onClick={event => {
            event.stopPropagation();
            const list = viewport.current;
            if (list) list.scrollBy({ left: Math.max(1, list.clientWidth - 34) });
          }}>
          +{hiddenCount}
        </button>
      ) : null}
      <HorizontalScrollbar target={viewport} label="Scroll task tags" />
    </div>
  );
}
export const formatTaskDuration = (value: unknown) => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return '—';
  const seconds = Math.floor(value / 1000);
  const parts = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60];
  return parts.map((part, index) => part ? `${part}${['h', 'm', 's'][index]}` : '').filter(Boolean).join(' ') || '0s';
};

function LiveRunDuration({ startedAt, recordedMs }: { startedAt: number; recordedMs: number }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  return <>{formatTaskDuration(recordedMs + Math.max(0, now - startedAt))}</>;
}

export function TaskMetadataPill({
  children,
  title,
  onActivate,
}: {
  children: ReactNode;
  title: string;
  onActivate?: () => void;
}) {
  if (onActivate) {
    return (
      <button
        type="button"
        className={`${TASK_METADATA_PILL_CLASS} text-left hover:bg-neutral-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-900/10`}
        title={title}
        onKeyDown={event => event.stopPropagation()}
        onClick={event => {
          event.preventDefault();
          event.stopPropagation();
          onActivate();
        }}
      >
        {children}
      </button>
    );
  }
  return (
    <span className={TASK_METADATA_PILL_CLASS} title={title}>
      {children}
    </span>
  );
}

export function getTaskAssigneeName(
  summary: P1ChatConversationSummary,
  names?: Map<string, string>
) {
  const context = summary.sessionContext as Record<string, unknown> | undefined;
  const deviceId = typeof context?.deviceId === 'string' ? context.deviceId : '';
  return deviceId ? names?.get(`${deviceId}:${summary.employeeId}`) : undefined;
}

export function TaskAssigneeAvatar({ name }: { name?: string }) {
  return name ? <ChatParticipantAvatar name={name} compact /> : null;
}

export function TaskCompactMetadata({
  summary,
  requesterEmail,
  issueKey,
  parentTaskLabels,
  onOpenParentTask,
  showStatus = true,
  showUsage,
  conversation,
  progressLoading = false,
  boardTags,
  assigneeName,
}: {
  summary: P1ChatConversationSummary;
  requesterEmail?: string;
  issueKey?: string;
  parentTaskLabels?: Map<string, ParentTaskLabel>;
  onOpenParentTask?: (parentId: string) => void;
  showStatus?: boolean;
  showUsage?: 'cost' | 'tokens-and-cost';
  conversation?: { sessionContext?: unknown };
  progressLoading?: boolean;
  boardTags?: string[];
  assigneeName?: string;
}) {
  const context = summary.sessionContext;
  const task =
    context &&
    typeof context === 'object' &&
    'task' in context &&
    context.task &&
    typeof context.task === 'object'
      ? (context.task as Record<string, unknown>)
      : null;
  const categories = getTaskDisplayCategories(task?.categories);
  const priority = getTaskPriority(summary)?.toUpperCase();
  const reference = task?.parentTaskReference as Record<string, unknown> | undefined;
  const parentId =
    typeof reference?.parentId === 'string'
      ? reference.parentId
      : typeof task?.parentTaskId === 'string'
        ? task.parentTaskId
        : '';
  const parent =
    parentId && parentId !== task?.id && parentId !== summary.id
      ? parentTaskLabels?.get(parentId) ??
        (typeof reference?.parentName === 'string'
          ? {
              name: reference.parentName,
              color: typeof reference.parentColor === 'string' ? reference.parentColor : undefined,
            }
          : undefined)
      : undefined;
  const requester =
    requesterEmail ??
    (typeof task?.requestedByEmail === 'string' ? task.requestedByEmail.trim() : '');
  const status = getTaskExecutionLabel(summary);
  const usage = task?.usage as SessionModelUsage | undefined;
  const showCost = isModelCostVisible();
  const estimatedCost = showCost ? usage?.estimatedCostUsd : undefined;

  if (boardTags) {
    const hasCost = typeof estimatedCost === 'number' && Number.isFinite(estimatedCost);
    const recordedMs = task?.runDurationMs;
    const recordedDuration = formatTaskDuration(recordedMs);
    const execution = getTaskExecution(summary);
    const latestRunStartedAt = task?.latestRunStartedAt;
    const startedAt = typeof latestRunStartedAt === 'string' ? Date.parse(latestRunStartedAt) : latestRunStartedAt;
    const showLiveDuration = status === 'In Progress' && execution?.state === 'running' &&
      typeof startedAt === 'number' && Number.isFinite(startedAt) && startedAt > 0;
    const tags = [...new Set([...categories, ...boardTags])];
    const severities = Array.isArray(task?.incidentSeverities) ? task.incidentSeverities : [];
    const rating = task?.reviewRating;
    const models = [...new Set(usage?.models ?? [])];
    const showDuration = showCost || showLiveDuration || recordedDuration !== '—';
    const pill = 'inline-flex max-w-40 shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium leading-4';
    const neutralPill = `${pill} border-neutral-300 dark:border-neutral-600`;
    const person = `${neutralPill} min-w-0 max-w-[55%] shrink bg-neutral-100 dark:bg-neutral-800`;
    const metric = 'inline-flex shrink-0 items-center gap-1 px-2 first:pl-0 last:pr-0';
    const icon = 'size-3.5 shrink-0';
    return (
      <div className="mt-2 min-w-0 space-y-2 text-xs text-neutral-900 dark:text-neutral-100">
        {priority || tags.length || severities.length || parent?.name.trim() ? (
          <TaskTagRow>
            {priority ? <span className={neutralPill} title={`Priority ${priority}`}>{priority}</span> : null}
            {severities.includes('high') ? <span className={`${pill} border-red-300 bg-red-100 text-red-900 dark:border-red-800 dark:bg-red-950 dark:text-red-200`}>High sev</span> : null}
            {severities.includes('low') ? <span className={`${pill} border-amber-300 bg-amber-100 text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200`}>Low sev</span> : null}
            {tags.map(tag => (
              <span key={tag} className={`${pill} border-violet-300 bg-violet-100 text-violet-900 dark:border-violet-700 dark:bg-violet-950 dark:text-violet-200`}>
                <HoverScrollTitle>{tag}</HoverScrollTitle>
              </span>
            ))}
            {parent?.name.trim() ? (
              <button type="button" className={neutralPill} title={`Parent task: ${parent.name}`}
                disabled={!parentTaskLabels?.has(parentId) || !onOpenParentTask}
                onClick={event => { event.stopPropagation(); onOpenParentTask?.(parentId); }}>
                <ListChecks className={icon} style={{ color: parent.color }} aria-hidden="true" />
                <HoverScrollTitle>{parent.name}</HoverScrollTitle>
              </button>
            ) : null}
          </TaskTagRow>
        ) : <div className="min-h-[1.375rem]" aria-hidden="true" />}
        {requester || assigneeName ? (
          <div className="flex min-w-0 items-center gap-2">
            {requester ? <span className={person}><UserRound className={icon} aria-hidden="true" /><HoverScrollTitle>{requester}</HoverScrollTitle></span> : null}
            {requester && assigneeName ? <span className="h-5 border-l border-neutral-300 dark:border-neutral-600" aria-hidden="true" /> : null}
            {assigneeName ? <span className={person}><Bot className={icon} aria-hidden="true" /><HoverScrollTitle>{assigneeName}</HoverScrollTitle></span> : null}
          </div>
        ) : null}
        {showDuration || usage ? <div className="flex min-w-0 items-center overflow-x-auto whitespace-nowrap border-y border-neutral-200 py-2 tabular-nums dark:border-neutral-700 [scrollbar-width:none]">
          {showDuration ? <span className={metric} title={showLiveDuration ? 'Task time including current elapsed time' : recordedDuration === '—' ? 'No recorded task time' : 'Recorded task time'}>
            <Clock3 className={icon} aria-hidden="true" />
            {showLiveDuration ? <LiveRunDuration key={startedAt} startedAt={startedAt} recordedMs={typeof recordedMs === 'number' && recordedDuration !== '—' ? recordedMs : 0} /> : recordedDuration}
          </span> : null}
          {showCost && usage ? <span className={`${metric} border-l border-neutral-200 dark:border-neutral-700`} title={hasCost ? 'Estimated model cost (USD)' : 'Model cost unavailable'}><Database className={icon} aria-hidden="true" />{hasCost ? formatUsageCost(estimatedCost) : '—'}</span> : null}
          {showCost || usage ? <span className={`${metric} border-l border-neutral-200 first:border-l-0 dark:border-neutral-700`} title="Input and output tokens"><FileText className={icon} aria-hidden="true" />{usage ? `↓ ${tokenCount.format(usage.inputTokens)} ↑ ${tokenCount.format(usage.outputTokens)}` : '—'}</span> : null}
        </div> : null}
        <div className="flex min-w-0 items-center justify-between gap-2">
          {showCost || models.length > 0 ? <div className="flex min-w-0 items-center gap-1.5 font-medium">
            <Box className={icon} aria-hidden="true" />
            <HoverScrollTitle>{models[0] ?? '—'}</HoverScrollTitle>
            {models.length > 1 ? <span className="shrink-0 rounded-full bg-neutral-200 px-1.5 dark:bg-neutral-700" title={models.slice(1).join(', ')}>+{models.length - 1}</span> : null}
          </div> : null}
          {rating === 'good' || rating === 'poor' ? (
            <div role="img" aria-label={`Reviewer rating: ${rating === 'good' ? 'Good job' : 'Could be better'}`} className="flex shrink-0 items-center gap-1 border-l border-neutral-200 pl-2 dark:border-neutral-700">
              <span className={`rounded-md p-1.5 ${rating === 'good' ? 'bg-emerald-500/20 text-emerald-700 dark:text-emerald-300' : 'text-neutral-500'}`}><ThumbsUp className={icon} aria-hidden="true" /></span>
              <span className={`rounded-md p-1.5 ${rating === 'poor' ? 'bg-red-500/20 text-red-700 dark:text-red-300' : 'text-neutral-500'}`}><ThumbsDown className={icon} aria-hidden="true" /></span>
            </div>
          ) : null}
        </div>
      </div>
    );
  }

  return (
    <div className="mt-2 flex min-w-0 flex-wrap items-center gap-1.5 text-[10px] font-medium text-neutral-500">
      {issueKey ? (
        <TaskMetadataPill title={issueKey}>
          <ListChecks className="h-3 w-3 shrink-0" aria-hidden="true" />
          <span className="break-words">{issueKey}</span>
        </TaskMetadataPill>
      ) : null}
      {showStatus && status && status !== 'Execution unavailable' ? (
        <span className="inline-flex shrink-0 items-center gap-1" title={status}>
          {status === 'Needs input' || status === 'Approval needed' ? (
            <AlertTriangle className="h-3 w-3 text-amber-600" aria-hidden="true" />
          ) : <CircleDot className="h-3 w-3" aria-hidden="true" />}
          {status}
        </span>
      ) : null}
      {priority ? (
        <TaskMetadataPill title={`Priority ${priority}`}>{priority}</TaskMetadataPill>
      ) : null}
      {showUsage === 'tokens-and-cost' && usage ? (
        <span className="tabular-nums">
          {(usage.inputTokens + usage.outputTokens).toLocaleString()} tokens
        </span>
      ) : null}
      {showUsage && typeof estimatedCost === 'number' && Number.isFinite(estimatedCost) ? (
        <span className="shrink-0 whitespace-nowrap tabular-nums" title="Estimated model cost (USD)">
          Est. {formatUsageCost(estimatedCost)}
        </span>
      ) : null}
      {categories.slice(0, 2).map(category => (
        <TaskMetadataPill key={category} title={category}>
          <span className="break-words">{category}</span>
        </TaskMetadataPill>
      ))}
      {categories.length > 2 ? (
        <span title={categories.slice(2).join(', ')}>+{categories.length - 2}</span>
      ) : null}
      {parent?.name.trim() && onOpenParentTask ? (
        <TaskMetadataPill
          title={`Parent task: ${parent.name}`}
          onActivate={parentTaskLabels?.has(parentId) ? () => onOpenParentTask(parentId) : undefined}
        >
          <ListChecks className="h-3 w-3 shrink-0" style={{ color: parent.color ?? '#6366f1' }} aria-hidden="true" />
          <span className="min-w-0 break-words">{parent.name}</span>
        </TaskMetadataPill>
      ) : null}
      {requester ? (
        <span
          className="min-w-0 truncate text-[10px] font-normal leading-4 text-neutral-500"
          title={`Requested by ${requester}`}
          aria-label={`Requested by ${requester}`}
        >
          {requester}
        </span>
      ) : null}
      <span className="min-w-0">
        <TaskChecklistProgress
          summary={summary}
          conversation={conversation}
          loading={progressLoading}
          compact
        />
      </span>
    </div>
  );
}

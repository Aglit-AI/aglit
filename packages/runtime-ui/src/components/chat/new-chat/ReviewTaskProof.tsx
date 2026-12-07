import { useQueries } from '@tanstack/react-query';
import { buildChatSessionPath } from '@aglit-ai/types';
import { useTaskEmployeeDirectory } from '../../../hooks/useTaskEmployeeDirectory';
import { useTaskQueryIdentity } from '../../../hooks/useTaskQueryIdentity';
import { useTasks, type Task } from '../../../hooks/useTasks';
import { executeTool } from '../../../hooks/useToolsAPI';
import { completionProofs } from '../../tasks/completionProofPreference';
import { CompletionProofGallery } from '../../tasks/InlineCompletionProof';
import { normalizeTodos } from '../dialog/useChatTodo';

export type ReviewProofCommit = { sha: string; title: string; date: string; task_id?: string; session_id?: string; chat_url?: string };
type ReviewScope = { deviceId?: string; employeeId: string };
type ScopedTask = Task & { __remoteDeviceId?: string; __remoteEmployeeId?: string };
type ChatTarget = NonNullable<Task['chatTarget']>;

function taskTarget(task: ScopedTask): ChatTarget | undefined {
  if (task.chatTarget) return task.chatTarget;
  const execution = task.delegatedExecution;
  if (execution?.sessionId) return { deviceId: execution.employeeDeviceId, employeeId: execution.employeeId, sessionId: execution.sessionId };
  if (task.chatSessionId && task.__remoteDeviceId && task.__remoteEmployeeId) {
    return { deviceId: task.__remoteDeviceId, employeeId: task.__remoteEmployeeId, sessionId: task.chatSessionId };
  }
}

function taskMatch(commit: ReviewProofCommit, tasks: ScopedTask[], repository?: string) {
  const ticket = commit.title.match(/\[([A-Z][A-Z0-9]*-\d+)\]/i)?.[1].toUpperCase();
  const commitUrl = repository ? `https://github.com/${repository}/commit/${commit.sha}`.toLowerCase() : undefined;
  const taskId = commit.task_id?.toUpperCase();
  const byRank = [
    (task: Task) => !!taskId && task.id.toUpperCase() === taskId,
    (task: ScopedTask) => !!commit.session_id && [task.chatSessionId, taskTarget(task)?.sessionId].includes(commit.session_id),
    (task: Task) => !!commitUrl && task.completionArtifacts?.some(artifact => artifact.kind === 'link' && artifact.url.toLowerCase() === commitUrl),
    (task: Task) => {
      const ids = [task.ticketId, task.delegatedExecution?.legacyTicketId].map(value => value?.toUpperCase());
      return !!((taskId && ids.includes(taskId)) || (ticket && ids.includes(ticket)));
    },
  ];
  for (const matches of byRank) {
    const candidates = tasks.filter(matches);
    if (candidates.length) return candidates.every(task => task.id === candidates[0].id) ? candidates[0] : undefined;
  }
}

export function useReviewTaskProofIndex(scope: ReviewScope, commits: ReviewProofCommit[], repository?: string) {
  const enabled = commits.length > 0 && !!scope.deviceId;
  const directory = useTaskEmployeeDirectory({ deviceId: scope.deviceId ?? '', employeeId: scope.employeeId }, enabled);
  const dates = commits.map(commit => Date.parse(commit.date)).filter(Number.isFinite);
  const rangeStart = dates.length ? new Date(Math.min(...dates) - 30 * 86_400_000).toISOString() : undefined;
  const rangeEnd = new Date().toISOString().slice(0, 10) + 'T23:59:59.999Z';
  const board = useTasks({
    enabled: enabled && directory.tasksReady && !!rangeStart,
    live: false, paginate: true, kind: 'task', dateField: 'activity', rangeStart, rangeEnd,
    ...directory.collectionScope, scopes: directory.employees,
  });
  return {
    loading: enabled && !directory.error && (!directory.ready || board.isLoading),
    unavailable: !enabled || !rangeStart || !directory.tasksReady || !!directory.error || !!board.error || !!board.hasNextPage,
    tasks: new Map(commits.map(commit => [commit.sha, taskMatch(commit, board.data, repository)])),
  };
}

type ProofIndex = ReturnType<typeof useReviewTaskProofIndex>;

export function ReviewTaskProof({ commits, index, deviceId, hasExtraProof = false }: {
  commits: ReviewProofCommit[]; index: ProofIndex; deviceId?: string; hasExtraProof?: boolean;
}) {
  const identity = useTaskQueryIdentity(deviceId);
  const tasks = [...new Map(commits.flatMap(commit => {
    const task = index.tasks.get(commit.sha);
    return task ? [[task.id, task] as const] : [];
  })).values()];
  const targets = [...new Map(tasks.flatMap(task => {
    const target = taskTarget(task);
    return target ? [[JSON.stringify(target), target] as const] : [];
  })).values()];
  const queries = useQueries({ queries: targets.map(target => ({
    queryKey: ['project-review-task-proof', identity.key, target.deviceId, target.employeeId, target.sessionId],
    enabled: identity.ready, staleTime: 30_000, retry: false,
    queryFn: async () => {
      const response = await executeTool({
        toolName: 'p1_todo', args: { action: 'view' }, ...target,
        source: 'user', userInitiated: true, persistExecution: false,
        x_aglit_ai_tool_reason: 'Load Project Review completion proof',
      });
      const data = response.success ? response.data as { todos?: unknown[]; items?: unknown[] } | undefined : undefined;
      const items = data?.todos ?? data?.items;
      if (!Array.isArray(items)) throw new Error('Task proof unavailable');
      return completionProofs(normalizeTodos(items));
    },
  })) });
  const hasProof = queries.some(query => query.data?.length);
  const externalChats = [...new Set(commits.flatMap(commit => commit.chat_url ?? []))];
  const loading = index.loading || queries.some(query => query.isPending);
  const unavailable = queries.some(query => query.isError) || tasks.some(task => !taskTarget(task)) ||
    (!targets.length && (index.unavailable || commits.some(commit => commit.task_id || commit.session_id || commit.chat_url || /\[[A-Z][A-Z0-9]*-\d+\]/i.test(commit.title))));
  return <div className="min-w-0 space-y-1 text-xs text-[var(--aglit-color-secondary)]">
    {targets.map((target, position) => {
      const proofs = queries[position]?.data;
      const href = buildChatSessionPath(target);
      return <div key={href}>
        {proofs?.length ? <CompletionProofGallery proofs={proofs} deviceId={target.deviceId} employeeId={target.employeeId} /> : null}
        <a href={href} className="underline">Open chat</a>
      </div>;
    })}
    {!targets.length && externalChats.map(url => <a key={url} href={url} target="_blank" rel="noreferrer" className="underline">Open chat</a>)}
    {!hasProof && !hasExtraProof && <p role="status">{loading ? 'Checking for task proof…' : unavailable ? 'Task proof unavailable' : 'No proof attached'}</p>}
  </div>;
}

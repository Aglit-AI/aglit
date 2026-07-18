import type { Task } from '@aglit-ai/types';

type RecentConversation = {
  id: string;
  sessionContext?: unknown;
  lastActivity?: unknown;
  lastMessageActivity?: unknown;
  startTime?: unknown;
  taskId?: unknown;
  task_id?: unknown;
};

type RecentConversationSource = {
  getRecentConversations: (query: Record<string, unknown>) => Promise<{
    conversations?: RecentConversation[];
  }>;
};

type TaskRecentPreview = {
  chatSessionId: string;
  framePath?: string;
  framePaths?: string[];
  firstMessage?: string;
  latestMessage?: string;
  latestKind?: string;
  latestIsReasoning?: boolean;
  timestampMs: number;
};

export type TaskPreviewEnrichmentOptions = {
  chatHistoryService: RecentConversationSource;
  workspaceId?: string | null;
  agentId?: string | null;
  limit?: number;
};

const TASK_PREVIEW_HISTORY_LIMIT = 40;
const INTERNAL_TASK_INSTRUCTION_LINE =
  /^\s*(?:BACKGROUND TASK EXECUTION|PROOF RECOVERY|CLARIFICATION POLICY):[^\r\n]*(?:\r?\n|$)/gim;

const asRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

const readTrimmedString = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;

export const sanitizeTaskPreviewText = (value: unknown): string | undefined => {
  const text = readTrimmedString(value);
  if (!text) return undefined;
  const sanitized = text.replace(INTERNAL_TASK_INSTRUCTION_LINE, '').trim();
  return sanitized || undefined;
};

const readStringList = (value: unknown): string[] => {
  if (!Array.isArray(value)) {
    return [];
  }
  return value
    .map(readTrimmedString)
    .filter((candidate): candidate is string => Boolean(candidate));
};

const uniqueStrings = (values: string[]): string[] => Array.from(new Set(values));

const readBoolean = (value: unknown): boolean | undefined =>
  typeof value === 'boolean' ? value : undefined;

const toTimestampMs = (value: unknown): number => {
  if (value instanceof Date) {
    const time = value.getTime();
    return Number.isFinite(time) ? time : 0;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === 'string' && value.trim()) {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
};

const getTaskChatSessionId = (task: Task): string | undefined => {
  const record = task as unknown as Record<string, unknown>;
  const runCandidates = [
    record.run,
    record.currentRun,
    record.latestRun,
    record.lastRun,
    record.taskRun,
  ]
    .map(asRecord)
    .filter((value): value is Record<string, unknown> => value !== null);

  return (
    readTrimmedString(record.chatSessionId) ??
    readTrimmedString(record.sessionId) ??
    runCandidates
      .map(
        candidate =>
          readTrimmedString(candidate.chatSessionId) ?? readTrimmedString(candidate.sessionId)
      )
      .find(Boolean)
  );
};

const getConversationTaskId = (conversation: RecentConversation): string | undefined => {
  const context = asRecord(conversation.sessionContext);
  const task = asRecord(context?.task);
  const runCandidates = [
    context?.run,
    context?.currentRun,
    context?.latestRun,
    context?.lastRun,
    context?.taskRun,
  ]
    .map(asRecord)
    .filter((value): value is Record<string, unknown> => value !== null);
  const conversationRecord = conversation as unknown as Record<string, unknown>;

  return (
    readTrimmedString(context?.taskId) ??
    readTrimmedString(context?.task_id) ??
    readTrimmedString(context?.sourceTaskId) ??
    readTrimmedString(task?.id) ??
    readTrimmedString(task?.taskId) ??
    readTrimmedString(conversationRecord.taskId) ??
    readTrimmedString(conversationRecord.task_id) ??
    runCandidates
      .map(candidate => readTrimmedString(candidate.taskId) ?? readTrimmedString(candidate.task_id))
      .find(Boolean)
  );
};

const getConversationRecentPreview = (
  conversation: RecentConversation
): TaskRecentPreview | null => {
  const context = asRecord(conversation.sessionContext);
  if (!context) {
    return null;
  }

  const framePaths = uniqueStrings([
    ...readStringList(context.recentPreviewFramePaths),
    ...readStringList(context.previewFramePaths),
    ...(readTrimmedString(context.recentPreviewFramePath)
      ? [readTrimmedString(context.recentPreviewFramePath)!]
      : []),
    ...(readTrimmedString(context.previewFramePath)
      ? [readTrimmedString(context.previewFramePath)!]
      : []),
  ]);
  const framePath = framePaths[0];
  const firstMessage = sanitizeTaskPreviewText(context.recentPreviewFirstMessage);
  const latestMessage = sanitizeTaskPreviewText(context.recentPreviewLatestMessage);
  const latestKind = readTrimmedString(context.recentPreviewLatestKind);
  const latestIsReasoning = readBoolean(context.recentPreviewLatestIsReasoning);

  if (!framePath && !firstMessage && !latestMessage) {
    return null;
  }

  return {
    chatSessionId: conversation.id,
    ...(framePath ? { framePath } : {}),
    ...(framePaths.length > 0 ? { framePaths } : {}),
    ...(firstMessage ? { firstMessage } : {}),
    ...(latestMessage ? { latestMessage } : {}),
    ...(latestKind ? { latestKind } : {}),
    ...(latestIsReasoning !== undefined ? { latestIsReasoning } : {}),
    timestampMs: Math.max(
      toTimestampMs(conversation.lastMessageActivity),
      toTimestampMs(conversation.lastActivity),
      toTimestampMs(conversation.startTime)
    ),
  };
};

const preferLatestPreview = (
  current: TaskRecentPreview | undefined,
  candidate: TaskRecentPreview
): TaskRecentPreview => {
  if (!current) {
    return candidate;
  }
  return candidate.timestampMs >= current.timestampMs ? candidate : current;
};

const applyPreviewToTask = (task: Task, preview: TaskRecentPreview | undefined): Task => {
  if (!preview) {
    return task;
  }

  const existing = task as unknown as Record<string, unknown>;
  const next: Record<string, unknown> = {
    ...existing,
    chatSessionId: readTrimmedString(existing.chatSessionId) ?? preview.chatSessionId,
  };

  if (preview.framePath) {
    next.recentPreviewFramePath = preview.framePath;
  }
  if (preview.framePaths && preview.framePaths.length > 0) {
    next.recentPreviewFramePaths = preview.framePaths;
  }
  if (preview.firstMessage) {
    next.recentPreviewFirstMessage = preview.firstMessage;
  }
  if (preview.latestMessage) {
    next.recentPreviewLatestMessage = preview.latestMessage;
  }
  if (preview.latestKind) {
    next.recentPreviewLatestKind = preview.latestKind;
  }
  if (preview.latestIsReasoning !== undefined) {
    next.recentPreviewLatestIsReasoning = preview.latestIsReasoning;
  }

  return next as unknown as Task;
};

export const enrichTasksWithRecentPreviews = async (
  tasks: Task[],
  options: TaskPreviewEnrichmentOptions
): Promise<Task[]> => {
  const workspaceId = readTrimmedString(options.workspaceId);
  if (!workspaceId || tasks.length === 0) {
    return tasks;
  }

  try {
    const agentId = readTrimmedString(options.agentId);
    const result = await options.chatHistoryService.getRecentConversations({
      workspaceId,
      ...(agentId ? { agentId } : {}),
      limit: Math.max(1, options.limit ?? TASK_PREVIEW_HISTORY_LIMIT),
      offset: 0,
      sortBy: 'lastActivity',
      sortOrder: 'desc',
      includeMessages: false,
      includeToolExecutions: false,
      includeHidden: false,
    });

    const previewByTaskId = new Map<string, TaskRecentPreview>();
    const previewBySessionId = new Map<string, TaskRecentPreview>();

    for (const conversation of result.conversations ?? []) {
      const preview = getConversationRecentPreview(conversation);
      if (!preview) {
        continue;
      }
      previewBySessionId.set(
        conversation.id,
        preferLatestPreview(previewBySessionId.get(conversation.id), preview)
      );
      const taskId = getConversationTaskId(conversation);
      if (taskId) {
        previewByTaskId.set(taskId, preferLatestPreview(previewByTaskId.get(taskId), preview));
      }
    }

    return tasks.map(task => {
      const chatSessionId = getTaskChatSessionId(task);
      const preview =
        previewByTaskId.get(task.id) ??
        (chatSessionId ? previewBySessionId.get(chatSessionId) : undefined);
      return applyPreviewToTask(task, preview);
    });
  } catch (error) {
    console.warn('[TaskPreviewEnrichment] Failed to load recent task previews:', error);
    return tasks;
  }
};

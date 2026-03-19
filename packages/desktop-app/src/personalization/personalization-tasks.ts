import { executeTool } from '../hooks/useToolsAPI';

export const MYRA_PERSONALIZATION_AGENT_ID = 'myra-personalization';
export const MYRA_PERSONALIZATION_REFRESH_TASK_ID = 'myra-personalization-refresh-on-demand';
export const MYRA_DAILY_GLINT_TASK_ID = 'myra-daily-glint-scheduled';
export const PERSONALIZATION_REFRESH_SYSTEM_TASK_KEY = MYRA_PERSONALIZATION_REFRESH_TASK_ID;
export const DAILY_GLINT_SYSTEM_TASK_KEY = MYRA_DAILY_GLINT_TASK_ID;

type RunPersonalizationRefreshOptions = {
  agentId: string;
};

type RunPersonalizationRefreshResult = {
  taskId: string;
  runId: string;
  sessionId?: string;
  data?: unknown;
};

type TaskRecord = {
  id: string;
  name?: string;
  categories?: string[];
  updatedAt?: string;
  isSystemTask?: boolean;
  systemTaskKey?: string;
  managedSource?: Record<string, unknown>;
  managedSourceUrl?: string;
  status?: string;
  trigger?: Array<{
    type?: string;
    frequency?: string;
    startDate?: string;
    timeOfDay?: string;
    timezone?: string;
    runOnNextAvailability?: boolean;
  }>;
};

const PERSONALIZATION_REFRESH_CATEGORY = 'personalization-refresh';
const DAILY_GLINT_CATEGORY = 'personalization-daily-glint';
const TASK_EXECUTION_METADATA_KEY = 'taskExecution';
const REFRESH_TASK_NAME = 'Refresh Glint';
const REFRESH_TASK_DESCRIPTION = 'Generate wow-worthy personalized art backgrounds and music.';
const DAILY_GLINT_TASK_NAME = 'Daily Glint';
const DAILY_GLINT_TASK_DESCRIPTION =
  'Run Myra once a day in Autopilot mode to refresh personalized backgrounds and music.';
const MYRA_PERSONALIZATION_REFRESH_TASK_MESSAGE = `Refresh Glint run contract (strict):

- Follow Myra's system prompt as the primary source of behavior and safety rules.
- Source photo selection must start from random user photos (use p1_photos get_random_photos_thumbnails/get_random_photos; only fall back to recents if random sampling fails).
- Complete one full run in this session: save exactly 5 backgrounds total (4 images + 1 video) and exactly 2 songs.
- Save outputs immediately with p1_system actions: update_home_background and update_home_music.
- Every photo-derived background save must include items[].originalPhotoFilePath with the exact source photo path.
- Final response must include concise proof counts and short publish follow-up suggestions.
- Do not auto-publish unless explicitly requested by the user.
`;
const PREVIOUS_PERSONALIZATION_REFRESH_KINDS = ['background', 'music', 'tasks'] as const;
let ensureGlintTasksPromise: Promise<{
  refreshTaskId: string;
  dailyTaskId: string;
}> | null = null;

export const getLocalIsoDate = (value = new Date()): string => {
  const year = value.getFullYear();
  const month = `${value.getMonth() + 1}`.padStart(2, '0');
  const day = `${value.getDate()}`.padStart(2, '0');
  return `${year}-${month}-${day}`;
};

const getTimeTrigger = (task: Pick<TaskRecord, 'trigger'>) =>
  task.trigger?.find(trigger => trigger.type === 'time') ?? null;

const getNonTimeTriggers = (task: Pick<TaskRecord, 'trigger'>) =>
  (task.trigger ?? []).filter(trigger => trigger.type !== 'time');

export const isDailySixAmTrigger = (task: Pick<TaskRecord, 'trigger'>): boolean => {
  const trigger = getTimeTrigger(task);
  return trigger?.frequency === 'daily' && trigger.timeOfDay === '06:00';
};

export const buildDailySixAmTrigger = (
  task: Pick<TaskRecord, 'trigger'>,
  options?: { runOnNextAvailability?: boolean }
) => {
  const existing = getTimeTrigger(task);
  return [
    ...getNonTimeTriggers(task),
    {
      type: 'time' as const,
      frequency: 'daily' as const,
      startDate: existing?.startDate || getLocalIsoDate(),
      timeOfDay: '06:00',
      timezone: existing?.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
      ...(options?.runOnNextAvailability !== undefined
        ? { runOnNextAvailability: options.runOnNextAvailability }
        : existing?.runOnNextAvailability !== undefined
          ? { runOnNextAvailability: existing.runOnNextAvailability }
          : {}),
    },
  ];
};

export const removeTimeTriggers = (task: Pick<TaskRecord, 'trigger'>) => getNonTimeTriggers(task);

const buildPersonalizationRefreshPrompt = (): string => MYRA_PERSONALIZATION_REFRESH_TASK_MESSAGE;

const normalizeSystemTaskKey = (value: string | undefined): string =>
  value?.trim().toLowerCase() ?? '';

const isManagedTask = (task: TaskRecord): boolean =>
  Boolean(task?.managedSource) ||
  (typeof task?.managedSourceUrl === 'string' && task.managedSourceUrl.trim().length > 0) ||
  /^import[a-z0-9]+_/i.test(task?.id ?? '');

const isManagedTaskMutationError = (message: string | undefined): boolean => {
  const normalized = String(message ?? '').toLowerCase();
  return (
    normalized.includes('managed by an aglit pointer reference') &&
    (normalized.includes('cannot be deleted locally') ||
      normalized.includes('is read-only') ||
      normalized.includes('cannot be updated locally'))
  );
};

const isTaskNotFoundError = (message: string | undefined): boolean =>
  String(message ?? '')
    .toLowerCase()
    .includes('task not found');

const hasCategory = (task: TaskRecord, category: string): boolean =>
  Array.isArray(task.categories) &&
  task.categories.some(
    value => typeof value === 'string' && value.trim().toLowerCase() === category.toLowerCase()
  );

const isSystemTaskKeyMatch = (task: TaskRecord, key: string): boolean =>
  task.isSystemTask === true && normalizeSystemTaskKey(task.systemTaskKey) === key.toLowerCase();

const isPreviousRefreshTask = (task: TaskRecord): boolean =>
  hasCategory(task, PERSONALIZATION_REFRESH_CATEGORY) &&
  PREVIOUS_PERSONALIZATION_REFRESH_KINDS.some(kind => hasCategory(task, kind));

const isOnDemandRefreshTask = (task: TaskRecord): boolean => {
  if (isPreviousRefreshTask(task)) {
    return false;
  }
  if (isSystemTaskKeyMatch(task, PERSONALIZATION_REFRESH_SYSTEM_TASK_KEY)) {
    return true;
  }
  return (
    normalizeSystemTaskKey(task.systemTaskKey) === '' &&
    hasCategory(task, PERSONALIZATION_REFRESH_CATEGORY)
  );
};

const isDailyGlintTask = (task: TaskRecord): boolean =>
  isSystemTaskKeyMatch(task, DAILY_GLINT_SYSTEM_TASK_KEY) ||
  hasCategory(task, DAILY_GLINT_CATEGORY);

const buildRefreshTaskSequence = (
  requestedAgentId: string,
  executionAgentId: string,
  options: {
    nodeId: string;
    label: string;
    description: string;
    openWindowedChat: boolean;
    autoApproveTools: boolean;
  }
) => ({
  tool: {
    id: options.nodeId,
    type: 'call-tool' as const,
    label: options.label,
    description: options.description,
    config: {
      toolId: 'p1_chat',
      arguments: {
        action: 'send_message',
        agent_id: executionAgentId,
        message: buildPersonalizationRefreshPrompt(),
        create_session_id: '{{workflow.runId}}',
        await_response: false,
      },
      metadata: {
        [TASK_EXECUTION_METADATA_KEY]: {
          openWindowedChat: options.openWindowedChat,
          autoApproveTools: options.autoApproveTools,
        },
        personalizationRefresh: {
          agentId: executionAgentId,
          requestedAgentId,
          mode: 'chat',
        },
      },
    },
  },
});

const sortTasksByRecency = (left: TaskRecord, right: TaskRecord) => {
  const leftUpdatedAt = Date.parse(left.updatedAt ?? '');
  const rightUpdatedAt = Date.parse(right.updatedAt ?? '');
  const leftTime = Number.isFinite(leftUpdatedAt) ? leftUpdatedAt : 0;
  const rightTime = Number.isFinite(rightUpdatedAt) ? rightUpdatedAt : 0;
  if (rightTime !== leftTime) {
    return rightTime - leftTime;
  }
  return right.id.localeCompare(left.id);
};

async function deletePreviousRefreshTasks(tasks: TaskRecord[]): Promise<void> {
  for (const task of tasks) {
    if (!task.id || !isPreviousRefreshTask(task) || isManagedTask(task)) {
      continue;
    }

    const deleteResult = await executeTool({
      toolName: 'p1_task',
      args: {
        action: 'delete',
        taskId: task.id,
      },
      x_aglit_ai_tool_reason: 'UI: Delete previous personalization refresh task',
    });

    if (!deleteResult.success) {
      if (isManagedTaskMutationError(deleteResult.error)) {
        continue;
      }
      throw new Error(
        deleteResult.error || `Failed to delete previous personalization refresh task ${task.id}.`
      );
    }
  }
}

async function keepLatestTaskAndDeleteDuplicates(
  tasks: TaskRecord[],
  predicate: (task: TaskRecord) => boolean,
  options: {
    dedupeReason: string;
    dedupeErrorPrefix: string;
  }
): Promise<TaskRecord | null> {
  const matchingTasks = tasks.filter(predicate);
  if (matchingTasks.length === 0) {
    return null;
  }

  const sorted = [...matchingTasks].sort(sortTasksByRecency);
  const keeper = sorted[0] ?? null;
  const duplicates = sorted.slice(1);

  for (const task of duplicates) {
    if (isManagedTask(task)) {
      continue;
    }
    const deleteResult = await executeTool({
      toolName: 'p1_task',
      args: {
        action: 'delete',
        taskId: task.id,
      },
      x_aglit_ai_tool_reason: options.dedupeReason,
    });

    if (!deleteResult.success) {
      if (isManagedTaskMutationError(deleteResult.error)) {
        continue;
      }
      throw new Error(deleteResult.error || `${options.dedupeErrorPrefix} ${task.id}.`);
    }
  }

  return keeper;
}

const buildDailySixAmTimeTrigger = (
  task: Pick<TaskRecord, 'trigger'> | null | undefined,
  options?: { runOnNextAvailability?: boolean }
) => {
  const existing = task ? getTimeTrigger(task) : null;
  return {
    type: 'time' as const,
    frequency: 'daily' as const,
    startDate: existing?.startDate || getLocalIsoDate(),
    timeOfDay: '06:00',
    timezone: existing?.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
    ...(options?.runOnNextAvailability !== undefined
      ? { runOnNextAvailability: options.runOnNextAvailability }
      : existing?.runOnNextAvailability !== undefined
        ? { runOnNextAvailability: existing.runOnNextAvailability }
        : {}),
  };
};

const resolveDailyTaskStatus = (
  existingDailyTask: TaskRecord | null,
  migratedRefreshTask: TaskRecord | null
): 'active' | 'paused' =>
  existingDailyTask?.status === 'active' ||
  (existingDailyTask == null &&
    migratedRefreshTask?.status === 'active' &&
    isDailySixAmTrigger(migratedRefreshTask))
    ? 'active'
    : 'paused';

const resolveDailyTaskTrigger = (
  existingDailyTask: TaskRecord | null,
  migratedRefreshTask: TaskRecord | null
) => {
  if (existingDailyTask && isDailySixAmTrigger(existingDailyTask)) {
    return [buildDailySixAmTimeTrigger(existingDailyTask)];
  }
  if (migratedRefreshTask && isDailySixAmTrigger(migratedRefreshTask)) {
    return [buildDailySixAmTimeTrigger(migratedRefreshTask)];
  }
  if (existingDailyTask) {
    return [buildDailySixAmTimeTrigger(existingDailyTask, { runOnNextAvailability: true })];
  }
  return [buildDailySixAmTimeTrigger(undefined, { runOnNextAvailability: true })];
};

async function upsertTask(
  existingTask: TaskRecord | null,
  payload: Record<string, unknown> & { name: string },
  options: {
    createReason: string;
    createError: string;
    updateReason: string;
    updateError: string;
    missingIdError: string;
  }
): Promise<string> {
  if (existingTask?.id) {
    if (isManagedTask(existingTask)) {
      return existingTask.id;
    }
    const updateResult = await executeTool({
      toolName: 'p1_task',
      args: {
        action: 'update',
        taskId: existingTask.id,
        ...payload,
      },
      x_aglit_ai_tool_reason: options.updateReason,
    });
    if (!updateResult.success) {
      if (isManagedTaskMutationError(updateResult.error)) {
        return existingTask.id;
      }
      throw new Error(updateResult.error || options.updateError);
    }
    return existingTask.id;
  }

  const createResult = await executeTool({
    toolName: 'p1_task',
    args: {
      action: 'create',
      ...payload,
    },
    x_aglit_ai_tool_reason: options.createReason,
  });
  if (!createResult.success) {
    throw new Error(createResult.error || options.createError);
  }
  const createdTaskId = (
    (createResult.data as { task?: { id?: string } } | undefined)?.task?.id ?? ''
  ).trim();
  if (!createdTaskId) {
    throw new Error(options.missingIdError);
  }
  return createdTaskId;
}

async function ensureGlintTasks(
  agentId: string
): Promise<{ refreshTaskId: string; dailyTaskId: string }> {
  const listResult = await executeTool({
    toolName: 'p1_task',
    args: {
      action: 'list',
    },
    x_aglit_ai_tool_reason: 'UI: Find existing Glint tasks',
  });

  const existingTasks = Array.isArray((listResult.data as { tasks?: unknown[] } | undefined)?.tasks)
    ? (((listResult.data as { tasks?: unknown[] }).tasks ?? []) as TaskRecord[])
    : [];

  await deletePreviousRefreshTasks(existingTasks);

  const existingRefreshTask = await keepLatestTaskAndDeleteDuplicates(
    existingTasks,
    isOnDemandRefreshTask,
    {
      dedupeReason: 'UI: Delete duplicate Refresh Glint system task',
      dedupeErrorPrefix: 'Failed to delete duplicate Refresh Glint task',
    }
  );
  const existingDailyTask = await keepLatestTaskAndDeleteDuplicates(
    existingTasks,
    isDailyGlintTask,
    {
      dedupeReason: 'UI: Delete duplicate Daily Glint system task',
      dedupeErrorPrefix: 'Failed to delete duplicate Daily Glint task',
    }
  );

  const refreshPayload = {
    name: REFRESH_TASK_NAME,
    description: REFRESH_TASK_DESCRIPTION,
    source: 'system',
    categories: [PERSONALIZATION_REFRESH_CATEGORY, MYRA_PERSONALIZATION_REFRESH_TASK_ID],
    isSystemTask: true,
    systemTaskKey: PERSONALIZATION_REFRESH_SYSTEM_TASK_KEY,
    status: 'active' as const,
    trigger: [
      {
        type: 'scenario' as const,
        scenarioId: 'personalization-refresh',
      },
    ],
    sequence: buildRefreshTaskSequence(agentId, MYRA_PERSONALIZATION_AGENT_ID, {
      nodeId: 'refresh-glint',
      label: REFRESH_TASK_NAME,
      description: REFRESH_TASK_DESCRIPTION,
      openWindowedChat: true,
      autoApproveTools: false,
    }),
  };

  const refreshTaskId = await upsertTask(existingRefreshTask, refreshPayload, {
    createReason: 'UI: Create Refresh Glint task',
    createError: 'Failed to create Refresh Glint task.',
    updateReason: 'UI: Update Refresh Glint task',
    updateError: 'Failed to update Refresh Glint task.',
    missingIdError: 'Failed to resolve Refresh Glint task id.',
  });

  const dailyPayload = {
    name: DAILY_GLINT_TASK_NAME,
    description: DAILY_GLINT_TASK_DESCRIPTION,
    source: 'system',
    categories: [DAILY_GLINT_CATEGORY, MYRA_DAILY_GLINT_TASK_ID],
    isSystemTask: true,
    systemTaskKey: DAILY_GLINT_SYSTEM_TASK_KEY,
    status: resolveDailyTaskStatus(existingDailyTask, existingRefreshTask),
    trigger: resolveDailyTaskTrigger(existingDailyTask, existingRefreshTask),
    sequence: buildRefreshTaskSequence(agentId, MYRA_PERSONALIZATION_AGENT_ID, {
      nodeId: 'daily-glint',
      label: DAILY_GLINT_TASK_NAME,
      description: DAILY_GLINT_TASK_DESCRIPTION,
      openWindowedChat: false,
      autoApproveTools: true,
    }),
  };

  const dailyTaskId = await upsertTask(existingDailyTask, dailyPayload, {
    createReason: 'UI: Create Daily Glint task',
    createError: 'Failed to create Daily Glint task.',
    updateReason: 'UI: Update Daily Glint task',
    updateError: 'Failed to update Daily Glint task.',
    missingIdError: 'Failed to resolve Daily Glint task id.',
  });

  return {
    refreshTaskId,
    dailyTaskId,
  };
}

export async function ensurePersonalizationGlintTasks({
  agentId,
}: RunPersonalizationRefreshOptions): Promise<{ refreshTaskId: string; dailyTaskId: string }> {
  if (!ensureGlintTasksPromise) {
    ensureGlintTasksPromise = ensureGlintTasks(agentId).finally(() => {
      ensureGlintTasksPromise = null;
    });
  }
  return await ensureGlintTasksPromise;
}

export async function ensurePersonalizationRefreshTask({
  agentId,
}: RunPersonalizationRefreshOptions): Promise<string> {
  const { refreshTaskId } = await ensurePersonalizationGlintTasks({ agentId });
  return refreshTaskId;
}

export async function ensureDailyPersonalizationTask({
  agentId,
}: RunPersonalizationRefreshOptions): Promise<string> {
  const { dailyTaskId } = await ensurePersonalizationGlintTasks({ agentId });
  return dailyTaskId;
}

const extractTaskChatSessionId = (runPayload: unknown): string | undefined => {
  const runRecord = runPayload as
    | {
        run?: {
          actionSnapshot?: {
            workflowContext?: {
              nodes?: Record<
                string,
                {
                  result?: {
                    data?: {
                      result?: {
                        sessionId?: string;
                      };
                    };
                  };
                  metadata?: {
                    chatSessionId?: string;
                    taskSessionId?: string;
                  };
                }
              >;
            };
          };
        };
      }
    | undefined;

  const nodes = runRecord?.run?.actionSnapshot?.workflowContext?.nodes;
  if (!nodes || typeof nodes !== 'object') {
    return undefined;
  }

  for (const node of Object.values(nodes)) {
    const candidates = [
      node?.result?.data?.result?.sessionId,
      node?.metadata?.chatSessionId,
      node?.metadata?.taskSessionId,
    ];
    for (const candidate of candidates) {
      if (typeof candidate === 'string' && candidate.trim().length > 0) {
        return candidate.trim();
      }
    }
  }

  return undefined;
};

export async function runPersonalizationRefresh({
  agentId,
}: RunPersonalizationRefreshOptions): Promise<RunPersonalizationRefreshResult> {
  const listResult = await executeTool({
    toolName: 'p1_task',
    args: {
      action: 'list',
    },
    x_aglit_ai_tool_reason: 'UI: Find Refresh Glint task before run',
  });

  const listedTasks = Array.isArray((listResult.data as { tasks?: unknown[] } | undefined)?.tasks)
    ? (((listResult.data as { tasks?: unknown[] }).tasks ?? []) as TaskRecord[])
    : [];
  const preferredTask = [...listedTasks].filter(isOnDemandRefreshTask).sort(sortTasksByRecency)[0];

  if (preferredTask?.id) {
    const preferredRunResult = await executeTool({
      toolName: 'p1_task',
      args: {
        action: 'run',
        taskId: preferredTask.id,
        arguments: {
          focus: true,
        },
      },
      x_aglit_ai_tool_reason: 'UI: Run Refresh Glint task by default-workspace task id',
    });
    const preferredRunId = String(
      (preferredRunResult.data as { runId?: string } | undefined)?.runId ?? ''
    ).trim();
    if (preferredRunResult.success && preferredRunId) {
      return {
        taskId: preferredTask.id,
        runId: preferredRunId,
        sessionId: extractTaskChatSessionId(preferredRunResult.data),
        data: preferredRunResult.data,
      };
    }
    if (!preferredRunResult.success && !isTaskNotFoundError(preferredRunResult.error)) {
      throw new Error(preferredRunResult.error || 'Failed to run Refresh Glint task.');
    }
  }

  const taskId = await ensurePersonalizationRefreshTask({ agentId });
  const runResult = await executeTool({
    toolName: 'p1_task',
    args: {
      action: 'run',
      taskId,
      arguments: {
        focus: true,
      },
    },
    x_aglit_ai_tool_reason: 'UI: Run Refresh Glint task',
  });
  if (!runResult.success) {
    throw new Error(runResult.error || 'Failed to run Refresh Glint task.');
  }

  const runId = String((runResult.data as { runId?: string } | undefined)?.runId ?? '').trim();
  if (!runId) {
    throw new Error('Failed to resolve Refresh Glint run id.');
  }

  const sessionId = extractTaskChatSessionId(runResult.data);

  return {
    taskId,
    runId,
    sessionId,
    data: runResult.data,
  };
}

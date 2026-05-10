import type { MobileToolExecutor } from '../../hooks/useMobileToolExecutors';

export const MOBILE_MYRA_PERSONALIZATION_AGENT_ID = 'myra-personalization';
export const MOBILE_MYRA_PERSONALIZATION_REFRESH_TASK_ID = 'myra-personalization-refresh-on-demand';
const MOBILE_MYRA_PERSONALIZATION_REFRESH_SYSTEM_TASK_KEY =
  MOBILE_MYRA_PERSONALIZATION_REFRESH_TASK_ID;

type ExecuteTaskTool = MobileToolExecutor<'p1_task'>;

type TaskRecord = {
  id: string;
  name?: string;
  categories?: string[];
  isSystemTask?: boolean;
  systemTaskKey?: string;
  managedSource?: Record<string, unknown>;
  managedSourceUrl?: string;
};

const PERSONALIZATION_REFRESH_CATEGORY = 'personalization-refresh';
const TASK_EXECUTION_METADATA_KEY = 'taskExecution';
const REFRESH_TASK_NAME = 'Refresh personalization';
const REFRESH_TASK_DESCRIPTION =
  'Ask Myra to generate wow-worthy personalized art backgrounds and music in one pass.';
const LEGACY_PERSONALIZATION_REFRESH_KINDS = ['background', 'music', 'tasks'] as const;

const formatTodayForPrompt = (): string =>
  new Intl.DateTimeFormat('en-US', {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    year: 'numeric',
  }).format(new Date());

const buildTodaySignificanceHint = (): string => {
  const today = new Date();
  if (today.getMonth() === 2 && today.getDate() === 8) {
    return `Today is ${formatTodayForPrompt()}, which is International Women's Day. If you find a genuinely meaningful relevant photo, let one background intentionally honor that significance and save specialEventLabel="International Women's Day". `;
  }
  return `Today is ${formatTodayForPrompt()}. If today has a widely recognized observance or significance that fits a real sentimental user photo, let one background reflect it and save a concise specialEventLabel. If there is no strong fit, skip the occasion instead of forcing a theme. `;
};

const buildPersonalizationRefreshPrompt = (agentId: string): string =>
  `Run one Myra personalization pass for agent \"${agentId}\". ` +
  "Follow Myra's system prompt as the primary source of behavior and safety rules. " +
  'Strict output contract for this run: save exactly 5 backgrounds total (4 images + 1 video) and exactly 2 songs; save each result immediately via update_home_background/update_home_music. ' +
  'For every photo-derived background save, include items[].originalPhotoFilePath with the exact source photo path. ' +
  'Do not auto-publish unless explicitly requested, and include concise publish follow-up suggestions in the final response. ' +
  buildTodaySignificanceHint();

const hasCategory = (task: TaskRecord, category: string): boolean =>
  Array.isArray(task.categories) &&
  task.categories.some(
    value => typeof value === 'string' && value.trim().toLowerCase() === category.toLowerCase()
  );

const isLegacyRefreshTask = (task: TaskRecord): boolean =>
  hasCategory(task, PERSONALIZATION_REFRESH_CATEGORY) &&
  LEGACY_PERSONALIZATION_REFRESH_KINDS.some(kind => hasCategory(task, kind));

const isConsolidatedRefreshTask = (task: TaskRecord): boolean =>
  hasCategory(task, PERSONALIZATION_REFRESH_CATEGORY) && !isLegacyRefreshTask(task);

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

const isTaskNotFoundError = (error: unknown): boolean => {
  const message = error instanceof Error ? error.message : String(error ?? '');
  return message.toLowerCase().includes('task not found');
};

const findExistingRefreshTask = (tasks: TaskRecord[]): TaskRecord | null =>
  tasks.find(task => task.id === MOBILE_MYRA_PERSONALIZATION_REFRESH_TASK_ID) ??
  tasks.find(
    task =>
      task.isSystemTask === true &&
      String(task.systemTaskKey ?? '')
        .trim()
        .toLowerCase() === MOBILE_MYRA_PERSONALIZATION_REFRESH_SYSTEM_TASK_KEY
  ) ??
  tasks.find(task => isConsolidatedRefreshTask(task)) ??
  null;

const buildRefreshTaskSequence = (requestedAgentId: string) => ({
  tool: {
    id: `task-node-${MOBILE_MYRA_PERSONALIZATION_REFRESH_TASK_ID}`,
    type: 'call-tool' as const,
    label: REFRESH_TASK_NAME,
    description: REFRESH_TASK_DESCRIPTION,
    config: {
      toolId: 'p1_chat',
      arguments: {
        action: 'send_message',
        agent_id: MOBILE_MYRA_PERSONALIZATION_AGENT_ID,
        message: buildPersonalizationRefreshPrompt(requestedAgentId),
        create_session_id: '{{workflow.runId}}',
        await_response: false,
      },
      metadata: {
        [TASK_EXECUTION_METADATA_KEY]: {
          openWindowedChat: false,
          autoApproveTools: false,
        },
        personalizationRefresh: {
          agentId: MOBILE_MYRA_PERSONALIZATION_AGENT_ID,
          requestedAgentId,
          mode: 'chat',
          autopilot: true,
        },
      },
    },
  },
});

const deleteLegacyRefreshTasks = async (
  executeTaskTool: ExecuteTaskTool,
  tasks: TaskRecord[]
): Promise<void> => {
  for (const task of tasks) {
    if (!task.id || !isLegacyRefreshTask(task) || isManagedTask(task)) {
      continue;
    }
    const deleteResult = await executeTaskTool(
      {
        action: 'delete',
        taskId: task.id,
      },
      'UI: Delete legacy personalization refresh task'
    );
    if (
      typeof deleteResult?.success === 'boolean' &&
      !deleteResult.success &&
      isManagedTaskMutationError(String(deleteResult?.error ?? ''))
    ) {
      continue;
    }
  }
};

export const ensureMobilePersonalizationRefreshTask = async (
  executeTaskTool: ExecuteTaskTool,
  agentId: string
): Promise<string> => {
  const listResult = await executeTaskTool(
    {
      action: 'list',
    },
    'UI: Find existing personalization refresh task'
  );

  const rawTasks =
    (listResult.tasks as unknown[]) ??
    (listResult.data as { tasks?: unknown[] } | undefined)?.tasks ??
    [];
  const existingTasks = Array.isArray(rawTasks) ? (rawTasks as TaskRecord[]) : [];

  await deleteLegacyRefreshTasks(executeTaskTool, existingTasks);

  const existingTask = findExistingRefreshTask(existingTasks);
  const payload = {
    name: REFRESH_TASK_NAME,
    description: REFRESH_TASK_DESCRIPTION,
    source: 'default-workspace',
    categories: [PERSONALIZATION_REFRESH_CATEGORY, MOBILE_MYRA_PERSONALIZATION_REFRESH_TASK_ID],
    isSystemTask: true,
    systemTaskKey: MOBILE_MYRA_PERSONALIZATION_REFRESH_SYSTEM_TASK_KEY,
    status: 'active' as const,
    trigger: [
      {
        type: 'scenario' as const,
        scenarioId: 'personalization-refresh',
      },
    ],
    sequence: buildRefreshTaskSequence(agentId),
  };

  if (existingTask?.id) {
    if (isManagedTask(existingTask)) {
      return existingTask.id;
    }
    const updateResult = await executeTaskTool(
      {
        action: 'update',
        taskId: existingTask.id,
        ...payload,
      },
      'UI: Update personalization refresh task'
    );
    if (
      typeof updateResult?.success === 'boolean' &&
      !updateResult.success &&
      isManagedTaskMutationError(String(updateResult?.error ?? ''))
    ) {
      return existingTask.id;
    }
    return existingTask.id;
  }

  const createResult = await executeTaskTool(
    {
      action: 'create',
      ...payload,
    },
    'UI: Create personalization refresh task'
  );
  const createdTaskId = String((createResult.task as { id?: string } | undefined)?.id ?? '').trim();
  if (!createdTaskId) {
    throw new Error('Failed to resolve personalization refresh task id.');
  }
  return createdTaskId;
};

export const runMobilePersonalizationRefresh = async (
  executeTaskTool: ExecuteTaskTool,
  agentId: string
): Promise<void> => {
  const listResult = await executeTaskTool(
    {
      action: 'list',
    },
    'UI: Find personalization refresh task before run'
  );
  const rawTasks =
    (listResult.tasks as unknown[]) ??
    (listResult.data as { tasks?: unknown[] } | undefined)?.tasks ??
    [];
  const existingTasks = Array.isArray(rawTasks) ? (rawTasks as TaskRecord[]) : [];

  const existingTask = findExistingRefreshTask(existingTasks);
  if (existingTask?.id) {
    try {
      const directRunResult = await executeTaskTool(
        {
          action: 'run',
          taskId: existingTask.id,
        },
        'UI: Run personalization refresh task by default-workspace task id'
      );
      const directRunId = String((directRunResult.runId as string | undefined) ?? '').trim();
      if (directRunId) {
        return;
      }
    } catch (error) {
      if (!isTaskNotFoundError(error)) {
        throw error;
      }
    }
  }

  const taskId = await ensureMobilePersonalizationRefreshTask(executeTaskTool, agentId);
  const runResult = await executeTaskTool(
    {
      action: 'run',
      taskId,
    },
    'UI: Run personalization refresh task'
  );
  const runId = String((runResult.runId as string | undefined) ?? '').trim();
  if (!runId) {
    throw new Error('Failed to resolve personalization refresh run id.');
  }
};

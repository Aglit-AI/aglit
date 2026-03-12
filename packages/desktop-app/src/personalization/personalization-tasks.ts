import { executeTool } from '../hooks/useToolsAPI';

export const MYRA_PERSONALIZATION_AGENT_ID = 'myra-personalization';
export const PERSONALIZATION_REFRESH_SYSTEM_TASK_KEY = 'personalization-refresh';
export const DAILY_GLINT_SYSTEM_TASK_KEY = 'personalization-daily-glint';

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
const REFRESH_TASK_DESCRIPTION =
  'Ask Myra to generate wow-worthy personalized art backgrounds and music in one pass.';
const DAILY_GLINT_TASK_NAME = 'Daily Glint';
const DAILY_GLINT_TASK_DESCRIPTION =
  'Run Myra once a day in Autopilot mode to refresh personalized backgrounds and music.';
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

const buildPersonalizationRefreshPrompt = (): string =>
  `You are to wow the user with your artistic flare with a goal to make the user come back daily to see your work.

Output contract (strict):
- Generate exactly 5 new home background items and save each immediately with p1_system action="update_home_background".
- Generate exactly 3 new home music items and save them with p1_system action="update_home_music".
- Immediate save rule (strict): as soon as one background or music artifact is finalized, save that single item immediately (do not wait for full-batch completion before updating home media).

Provider auth and parallelization contract (strict):
- Before any generation/edit actions, run a single parallel provider preflight with \`p1_system\` action=\`execute_tools\` and \`waitForResults: true\` across the providers you will use in this run (at minimum: custom_web_chatgpt, custom_web_gemini, custom_web_grok, custom_web_suno) using this explicit action mapping: custom_web_chatgpt=\`send_message\`, custom_web_gemini=\`send_message\`, custom_web_grok=\`send_message\`, custom_web_suno=\`send_message\`.
- Never send placeholder readiness chatter. Do not send messages like "Quick readiness check. Reply with READY only." (or equivalent boilerplate).
- If \`send_message\` is required for preflight, use your first real generation/music prompt and treat that call as readiness + generation; do not post a standalone ready-check message.
- Canonical ChatGPT/Gemini action policy: use \`send_message\` for preflight and generation, and use \`login_with_google\` only when blocked by auth.
- Parse the preflight results. For every provider that reports not logged in/signed out/needs auth, run a second \`p1_system\` action=\`execute_tools\` call to perform provider login actions for all blocked providers in parallel (use \`login_with_google\` where supported), then retry the first generation call once for those providers.
- After providers are ready, run image/music/video generation/edit calls via \`p1_system\` action=\`execute_tools\` in parallel whenever the calls are independent.
- For fire-and-forget parallel calls, use returned \`toolExecutionId\` values and monitor completion with \`p1_system\` action="wait" (\`tool_execution_id\`) followed by \`p1_system\` action="view_tool_result" (\`toolExecutionId\`).

Background goals:
- Use visibly different art styles across all 5 outputs (not minor filter variants).
- Keep recognizable people/subjects when personal photos are used.
- Photo-source path hint: Use p1_office action="get_random_photos_thumbnails" to sample random photos from the user.
- Select exactly 5 source photos by randomizing the sampled user-photo candidates each run (recency weighting is fine, fixed index picking is not).
- If the random sample returns no usable photos, then fall back to targeted Pictures-directory discovery and continue the run.
- Express video/news/show/sports interests as visual background concepts.
- Express food and restaurant ideas as playful/funny visual concepts (for example stylized scenes of the user with the dish) instead of DoorDash/Yelp tasks.
- Include at least 1 animated background/video variant when motion improves the concept.
- Avoid text overlays, CTA copy, logos, and watermark-like artifacts.
- If a provider tab/window was opened for generation, close it with p1_browser action="close_tab" after assets are saved.

Music goals:
- Match the user's taste signals and current interests.
- At least 1 track should tie directly to a timely user interest (for example EDM + the game they are watching).
- Save meaningful titles and metadata (never generic filenames).

Quality bar:
- Reject and retry weak, blurry, artifact-heavy, or incoherent outputs.
- Finish only after 5 successful background saves and 3 successful music saves.`;

const normalizeSystemTaskKey = (value: string | undefined): string =>
  value?.trim().toLowerCase() ?? '';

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
        agent_id: MYRA_PERSONALIZATION_AGENT_ID,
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
          agentId: MYRA_PERSONALIZATION_AGENT_ID,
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
    if (!task.id || !isPreviousRefreshTask(task)) {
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
    const deleteResult = await executeTool({
      toolName: 'p1_task',
      args: {
        action: 'delete',
        taskId: task.id,
      },
      x_aglit_ai_tool_reason: options.dedupeReason,
    });

    if (!deleteResult.success) {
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
    categories: [PERSONALIZATION_REFRESH_CATEGORY],
    isSystemTask: true,
    systemTaskKey: PERSONALIZATION_REFRESH_SYSTEM_TASK_KEY,
    status: 'active' as const,
    trigger: [
      {
        type: 'scenario' as const,
        scenarioId: 'personalization-refresh',
      },
    ],
    sequence: buildRefreshTaskSequence(agentId, {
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
    categories: [DAILY_GLINT_CATEGORY],
    isSystemTask: true,
    systemTaskKey: DAILY_GLINT_SYSTEM_TASK_KEY,
    status: resolveDailyTaskStatus(existingDailyTask, existingRefreshTask),
    trigger: resolveDailyTaskTrigger(existingDailyTask, existingRefreshTask),
    sequence: buildRefreshTaskSequence(agentId, {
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

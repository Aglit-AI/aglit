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
const REFRESH_TASK_DESCRIPTION = 'Generate wow-worthy personalized art backgrounds and music.';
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
  `Refresh Glint execution contract (strict, this run overrides normal heuristics):

Goal:
- Save exactly 5 new backgrounds and exactly 3 new music tracks.
- Save each finalized artifact immediately (no batch wait).

Step-by-step process (required):
1. Make a todo checklist. Then run these in parallel: Spotify liked songs/playlists, YouTube watch history, browser history, 5 random safe photos, weather, and headlines from Fox, CNN, and Reuters.
2. Use that data to create 1 sung flash-briefing song in the current format: greeting + date + weather + top headlines, personalized from Spotify/YouTube/history.
3. Generate 5 image candidates and review all 5 for quality, safety, and style fit.
4. If fewer than 3 are high quality, keep generating replacements until at least 3 are high quality.
5. In parallel, run 2 ChatGPT image generations in different Myra styles and 1 Grok animated generation. For Grok, ask it to restyle + animate in one pass using one Myra style (for example: Van Gogh-inspired, Picasso/cubist, anime-inspired). Keep people and main subjects clearly recognizable while adapting color, texture, and composition to the style. Randomly pick from the best-fit styles for that image. Prefer Grok for animation and when quality is equal.

Execution requirements:
- Never call a custom_web_* tool without an explicit action argument.
- For custom_web_chatgpt/custom_web_suno/custom_web_grok, if a call returns not_logged_in or shows an account chooser, immediately run login_with_google and select the first available Google account (primary/default email) before retrying generation.
- For custom_web_grok action="imagine", always attach at least one file via fileAssetPaths. For video, use either a strong source photo or a styled image from this run, but make the prompt match the actual attached input.
- For Grok media generation, use action="imagine" (not send_message).

Minimal context only:
- At most one p1_photos call (prefer action="get_recent_photos", limit <= 8) to get concrete source file paths.
- At most one compact memory read pass for taste hints, viewing youtube history, spotify play history, browser history, etc. Prefer the current agent's memory tools first, and also check p1_agent action="view_other_agent_memories" with agentId="root-agent" for extra personalization tips when useful.
- After that, immediately run provider readiness checks in parallel via p1_system execute_tools.

Background contract:
- Save 5 backgrounds via p1_system action="update_home_background" with items[].filePath + items[].mediaType.
- At least 4 saved backgrounds must be images (mediaType="image") from downloadable generated outputs.
- Personalization is mandatory: use concrete user photo file paths from the single photos call as source material for image generation/editing.
- At least 3 saved image backgrounds must be clearly grounded in those user photos while preserving recognizable people/subjects.
- For any saved background derived from a personal photo, include items[].originalPhotoFilePath in update_home_background and set it to the exact source photo path used.
- Sensitive-photo exclusion is strict: never use funeral/memorial/gravesite/casket imagery, medical/hospital scenes, nudity/sexual content, private documents, or any clearly intimate/private album content.
- If a candidate photo appears sensitive or ambiguous after inspection, skip it and choose another source photo.
- Never use hidden/locked/private-album photos unless the user explicitly asks for them in this run.
- First image-generation wave must run in parallel: 2 ChatGPT image generations + 1 Grok animated generation in a selected Myra style.
- For ChatGPT image calls, the prompt must explicitly say "Create a new image ..." (or "Create a new image using the attached photo as reference ..."). Do not use "edit/retouch/modify this image" phrasing, which can trigger weak editor-style outputs.
- At least 1 saved background must be a true video (mediaType="video") from a downloadable video file.
- For video generation, call custom_web_grok action="imagine" with a real personal source image or a styled image from this run attached via fileAssetPaths, but never describe the input as "already-styled" unless that is literally true.
- The Grok video prompt must ask Grok to stylize and animate the attached image in one pass using one Myra style (for example: Van Gogh-inspired or Picasso/cubist), chosen randomly from styles that fit the image, while keeping people/main subjects recognizable.
- If one provider fails, immediately try the next provider/tool; do not loop on one failing path.

Music contract:
- Save 3 tracks via p1_system action="update_home_music".
- Each saved track must include a real local audio filePath, title, and prompt.
- Prefer custom_web_suno send_message with download enabled; if blocked, use another available music-capable provider.
- The first saved Suno track must be a sung flash briefing, not an instrumental. It should greet the user by name, say "Hi <name>, this is your briefing for <date>", and reference current top news in the lyrics. You should look up from popular news sources like CNN, NYT, WSJ, etc.
- The second saved Suno track must be a sung personalized song grounded in the user's tastes/history, not a generic filler prompt. You should look up from the user's liked songs and Spotify playlists and Youtube history.
- Do not use a throwaway readiness/preflight music prompt. If Suno is used during the music slice, the prompt must already be one of the required final tracks.

Quality + completion:
- Do not finish until 5 backgrounds + 3 music items are successfully saved.
- Final response must include concise proof counts and which tools produced each saved asset.

CRITICAL: After you finish generating, close the browser tab for each of the tool/actions.
`;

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
    categories: [DAILY_GLINT_CATEGORY],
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

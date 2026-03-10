import { executeTool } from '../hooks/useToolsAPI';

export const MYRA_PERSONALIZATION_AGENT_ID = 'myra-personalization';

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
const PERSONALIZATION_REFRESH_SYSTEM_TASK_KEY = 'personalization-refresh';
const TASK_EXECUTION_METADATA_KEY = 'taskExecution';
const REFRESH_TASK_NAME = 'Refresh personalization';
const REFRESH_TASK_DESCRIPTION =
  'Ask Myra to generate wow-worthy personalized art backgrounds and music in one pass.';
const LEGACY_PERSONALIZATION_REFRESH_KINDS = ['background', 'music', 'tasks'] as const;
let ensureRefreshTaskPromise: Promise<string> | null = null;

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

Provider auth and parallelization contract (strict):
- Before any generation/edit actions, run a single parallel login preflight with \`p1_system_execute_tools\` and \`waitForResults: true\` across the providers you will use in this run (at minimum: custom_web_chatgpt, custom_web_gemini, custom_web_grok, custom_web_suno) using each tool's \`check_login\` action when available.
- Parse the login preflight results. For every provider that reports not logged in/signed out/needs auth, run a second \`p1_system_execute_tools\` call to perform provider login actions for all blocked providers in parallel (for example \`open\`, \`google_login_assist\`, \`sign_in_assist\` as supported by that tool), then re-run \`check_login\` once for those providers.
- After providers are ready, run image/music/video generation/edit calls via \`p1_system_execute_tools\` in parallel whenever the calls are independent.
- For fire-and-forget parallel calls, use returned \`toolExecutionId\` values and monitor completion with \`p1_system\` action="wait" (\`tool_execution_id\`) followed by \`p1_system\` action="view_tool_result" (\`toolExecutionId\`).

Background goals:
- Use visibly different art styles across all 5 outputs (not minor filter variants).
- Keep recognizable people/subjects when personal photos are used.
- Photo-source path hint: Use p1_office action="get_random_photos_thumbnails" to sample random photos from the user.
- For the 3 older photos, compute a deterministic date-seeded random number from today's local date (YYYYMMDD) and use it to choose older indices so picks rotate by day but remain stable within the same day.
- Express video/news/show/sports interests as visual background concepts.
- Express food and restaurant ideas as playful/funny visual concepts (for example stylized scenes of the user with the dish) instead of DoorDash/Yelp tasks.
- Include at least 1 animated background/video variant when motion improves the concept.
- Avoid text overlays, CTA copy, logos, and watermark-like artifacts.
- If a provider tab/window was opened for generation, close it after assets are saved.

Music goals:
- Match the user's taste signals and current interests.
- At least 1 track should tie directly to a timely user interest (for example EDM + the game they are watching).
- Save meaningful titles and metadata (never generic filenames).

Quality bar:
- Reject and retry weak, blurry, artifact-heavy, or incoherent outputs.
- Finish only after 5 successful background saves and 3 successful music saves.`;


const hasCategory = (task: TaskRecord, category: string): boolean =>
  Array.isArray(task.categories) &&
  task.categories.some(
    value => typeof value === 'string' && value.trim().toLowerCase() === category.toLowerCase()
  );

const isLegacyRefreshTask = (task: TaskRecord): boolean =>
  hasCategory(task, PERSONALIZATION_REFRESH_CATEGORY) &&
  LEGACY_PERSONALIZATION_REFRESH_KINDS.some(kind => hasCategory(task, kind));

const isConsolidatedRefreshTask = (task: TaskRecord): boolean =>
  ((task.isSystemTask === true && task.systemTaskKey === PERSONALIZATION_REFRESH_SYSTEM_TASK_KEY) ||
    hasCategory(task, PERSONALIZATION_REFRESH_CATEGORY)) &&
  !isLegacyRefreshTask(task);

const findExistingRefreshTasks = (tasks: TaskRecord[]): TaskRecord[] =>
  tasks.filter(task => isConsolidatedRefreshTask(task));

const buildRefreshTaskSequence = (requestedAgentId: string) => ({
  tool: {
    id: 'personalization-refresh',
    type: 'call-tool' as const,
    label: REFRESH_TASK_NAME,
    description: REFRESH_TASK_DESCRIPTION,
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
          openWindowedChat: false,
          autoApproveTools: true,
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

async function deleteLegacyRefreshTasks(tasks: TaskRecord[]): Promise<void> {
  for (const task of tasks) {
    if (!task.id || !isLegacyRefreshTask(task)) {
      continue;
    }

    const deleteResult = await executeTool({
      toolName: 'p1_task',
      args: {
        action: 'delete',
        taskId: task.id,
      },
      x_aglit_ai_tool_reason: 'UI: Delete legacy personalization refresh task',
    });

    if (!deleteResult.success) {
      throw new Error(
        deleteResult.error || `Failed to delete legacy personalization refresh task ${task.id}.`
      );
    }
  }
}

async function deleteDuplicateRefreshTasks(tasks: TaskRecord[]): Promise<TaskRecord | null> {
  const refreshTasks = findExistingRefreshTasks(tasks);
  if (refreshTasks.length === 0) {
    return null;
  }

  const sorted = [...refreshTasks].sort((left, right) => {
    const leftUpdatedAt = Date.parse(left.updatedAt ?? '');
    const rightUpdatedAt = Date.parse(right.updatedAt ?? '');
    const leftTime = Number.isFinite(leftUpdatedAt) ? leftUpdatedAt : 0;
    const rightTime = Number.isFinite(rightUpdatedAt) ? rightUpdatedAt : 0;
    if (rightTime !== leftTime) {
      return rightTime - leftTime;
    }
    return right.id.localeCompare(left.id);
  });
  const keeper = sorted[0] ?? null;
  const duplicates = sorted.slice(1);

  for (const task of duplicates) {
    const deleteResult = await executeTool({
      toolName: 'p1_task',
      args: {
        action: 'delete',
        taskId: task.id,
      },
      x_aglit_ai_tool_reason: 'UI: Delete duplicate personalization refresh system task',
    });

    if (!deleteResult.success) {
      throw new Error(
        deleteResult.error || `Failed to delete duplicate personalization refresh task ${task.id}.`
      );
    }
  }

  return keeper;
}

async function ensureRefreshTask(agentId: string): Promise<string> {
  const listResult = await executeTool({
    toolName: 'p1_task',
    args: {
      action: 'list',
    },
    x_aglit_ai_tool_reason: 'UI: Find existing personalization refresh task',
  });

  const existingTasks = Array.isArray((listResult.data as { tasks?: unknown[] } | undefined)?.tasks)
    ? (((listResult.data as { tasks?: unknown[] }).tasks ?? []) as TaskRecord[])
    : [];

  await deleteLegacyRefreshTasks(existingTasks);

  const existingTask = await deleteDuplicateRefreshTasks(existingTasks);
  const payload = {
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
    sequence: buildRefreshTaskSequence(agentId),
  };

  if (existingTask?.id) {
    const updateResult = await executeTool({
      toolName: 'p1_task',
      args: {
        action: 'update',
        taskId: existingTask.id,
        ...payload,
      },
      x_aglit_ai_tool_reason: 'UI: Update personalization refresh task',
    });
    if (!updateResult.success) {
      throw new Error(updateResult.error || 'Failed to update personalization refresh task.');
    }
    return existingTask.id;
  }

  const createResult = await executeTool({
    toolName: 'p1_task',
    args: {
      action: 'create',
      ...payload,
    },
    x_aglit_ai_tool_reason: 'UI: Create personalization refresh task',
  });
  if (!createResult.success) {
    throw new Error(createResult.error || 'Failed to create personalization refresh task.');
  }
  const createdTaskId = (
    (createResult.data as { task?: { id?: string } } | undefined)?.task?.id ?? ''
  ).trim();
  if (!createdTaskId) {
    throw new Error('Failed to resolve personalization refresh task id.');
  }
  return createdTaskId;
}

export async function ensurePersonalizationRefreshTask({
  agentId,
}: RunPersonalizationRefreshOptions): Promise<string> {
  if (!ensureRefreshTaskPromise) {
    ensureRefreshTaskPromise = ensureRefreshTask(agentId).finally(() => {
      ensureRefreshTaskPromise = null;
    });
  }
  return await ensureRefreshTaskPromise;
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
    x_aglit_ai_tool_reason: 'UI: Run personalization refresh task',
  });
  if (!runResult.success) {
    throw new Error(runResult.error || 'Failed to run personalization refresh task.');
  }

  const runId = String((runResult.data as { runId?: string } | undefined)?.runId ?? '').trim();
  if (!runId) {
    throw new Error('Failed to resolve personalization refresh run id.');
  }

  const sessionId = extractTaskChatSessionId(runResult.data);

  return {
    taskId,
    runId,
    sessionId,
    data: runResult.data,
  };
}

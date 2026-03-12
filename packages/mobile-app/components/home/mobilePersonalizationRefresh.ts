export const MOBILE_MYRA_PERSONALIZATION_AGENT_ID = 'myra-personalization';

type ExecuteTaskTool = (
  args: Record<string, unknown>,
  reason: string
) => Promise<Record<string, unknown>>;

type TaskRecord = {
  id: string;
  name?: string;
  categories?: string[];
};

const PERSONALIZATION_REFRESH_CATEGORY = 'personalization-refresh';
const TASK_EXECUTION_METADATA_KEY = 'taskExecution';
const LAMBDA_TASK_METADATA_KEY = 'lambdaTask';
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
  `Run one Myra personalization pass for agent "${agentId}" focused on wow-factor backgrounds and music. ` +
  'Do not split the work into multiple runs. Do not change theme, fonts, or colors. ' +
  'Output contract (strict): generate exactly 5 new home backgrounds and save each immediately via update_home_background; generate exactly 3 new home music items and save via update_home_music; do not create proactive tasks. ' +
  'Do not send placeholder readiness chatter such as "Quick readiness check. Reply with READY only."; if a provider check is needed, combine it with the first real generation prompt. ' +
  'Background goals: use 5 clearly different art styles, keep recognizable subjects when personal photos exist, and prioritize strong transformations over subtle filters. ' +
  'Photo-source path hint: macOS -> ~/Pictures/Photos Library.photoslibrary/originals, ~/Pictures, ~/Pictures/Photos Library.photoslibrary/resources/derivatives/masters, then ~/Pictures/Photos Library.photoslibrary/resources/derivatives/cvt; Windows -> Pictures\\\\iCloud Photos\\\\Photos, Pictures\\\\Camera Roll, Pictures, OneDrive\\\\Pictures, Pictures\\\\iCloud Photos\\\\Downloads, Pictures\\\\iCloud Photos\\\\Shared, LocalAppData\\\\Packages\\\\Microsoft.YourPhone_8wekyb3d8bbwe\\\\LocalCache\\\\PhotoStorage, and LocalAppData\\\\Packages\\\\Microsoft.YourPhone_8wekyb3d8bbwe\\\\LocalCache\\\\ImageCache. ' +
  'Photo selection hint: randomize the sampled user-photo candidates and use exactly 5 source photos each run (you may weight toward recency, but avoid fixed deterministic index rules). ' +
  'If random sampling returns no usable photos, fall back to targeted discovery in the hinted directories. ' +
  'Represent video/news/show/sports interests as visual background concepts instead of task cards. ' +
  'Represent food or restaurant ideas as playful/funny visual scenes (for example a stylized user-with-dish moment) instead of DoorDash/Yelp tasks. ' +
  'Include at least one animated background/video variant when motion improves the concept. ' +
  'Avoid text overlays, CTA copy, logos, and watermark-like artifacts. ' +
  'Generally avoid opening new browser windows/tabs; prefer existing provider context first. ' +
  'If you open a provider tab/window for generation, close it after assets are saved. ' +
  'If a file-search result looks malformed (for example command text instead of absolute image paths), retry focused path searches in those hint directories and open at least 3 concrete files with p1_file action=\"view\" before marking personal photos unavailable. ' +
  'Music goals: align with the user taste profile and current interests, with at least one timely concept track (for example EDM + a live game they follow). Save meaningful titles and metadata. ' +
  buildTodaySignificanceHint() +
  'Quality bar: reject and retry weak/blurry/incoherent results. Finish only after 5 successful background saves and 3 successful music saves.';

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

const findExistingRefreshTask = (tasks: TaskRecord[]): TaskRecord | null =>
  tasks.find(task => isConsolidatedRefreshTask(task)) ?? null;

const buildRefreshTaskLambdaCode = (agentId: string): string =>
  `const personalizationAgentId = ${JSON.stringify(MOBILE_MYRA_PERSONALIZATION_AGENT_ID)};
const targetAgentId = ${JSON.stringify(agentId)};
const message = ${JSON.stringify(buildPersonalizationRefreshPrompt(agentId))};
const summary = ${JSON.stringify(`${REFRESH_TASK_NAME} started.`)};

const invokeApi = async (method, path, body) => {
  if (!window?.electronAPI?.invoke) {
    throw new Error('Electron IPC not available.');
  }
  return await window.electronAPI.invoke('api', {
    method,
    path,
    body,
  });
};

const executeRootTool = async (toolName, args, reason) => {
  const requestId = 'lambda:' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
  const response = await invokeApi(
    'POST',
    '/agents/root-agent/tools/execute',
    {
      jsonrpc: '2.0',
      id: requestId,
      params: {
        name: toolName,
        arguments: {
          ...(args || {}),
          x_aglit_ai_tool_reason: reason,
          __userInitiated: true,
        },
      },
      context: {
        sessionId: 'hidden',
        agentId: 'root-agent',
        userHidden: true,
      },
      _meta: {
        sessionId: 'hidden',
        conversationSessionId: 'hidden',
        stream: false,
        source: 'user',
        hiddenFromConversation: true,
      },
    }
  );
  if (response?.error) {
    throw new Error(response.error.message || 'Tool execution failed');
  }
  return response?.result?._meta?.result ?? response?.result?._meta ?? response?.result;
};

return (async () => {
  const initResult = await invokeApi(
    'POST',
    '/agents/' + encodeURIComponent(personalizationAgentId) + '/sessions/init',
    {
      userInitiated: true,
    }
  );
  const sessionId =
    typeof initResult?.sessionId === 'string' && initResult.sessionId.trim().length > 0
      ? initResult.sessionId.trim()
      : null;
  if (!sessionId) {
    throw new Error('Failed to initialize Myra session.');
  }

  await executeRootTool(
    'p1_chat',
    {
      action: 'set_agent_mode',
      sessionId,
      agentId: personalizationAgentId,
      autoApproveTools: true,
    },
    'Enable autopilot for Myra personalization session'
  );

  const streamId =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : 'personalization:' + Date.now().toString(36);

  const executeOneShot = window?.electronAPI?.agentSessions?.executeOneShot;
  if (typeof executeOneShot !== 'function') {
    throw new Error('Provider invocation IPC is not available.');
  }

  if (window?.electronAPI?.avatarMode?.enable) {
    void window.electronAPI.avatarMode.enable(personalizationAgentId, sessionId, 'text', {
      skipMinimize: true,
    });
  }

  void executeOneShot({
    agentId: personalizationAgentId,
    query: message,
    sessionId,
    streamId,
    hidden: false,
  }).catch(error => {
    console.warn('[personalizationRefresh] Failed to launch Myra executeOneShot stream:', error);
  });

  return {
    success: true,
    sessionId,
    agentId: personalizationAgentId,
    targetAgentId,
    summary,
  };
})()`;

const buildRefreshTaskSequence = (agentId: string) => ({
  tool: {
    id: 'personalization-refresh',
    type: 'call-tool' as const,
    label: REFRESH_TASK_NAME,
    description: REFRESH_TASK_DESCRIPTION,
    config: {
      toolId: 'p1_system',
      arguments: {
        action: 'execute_app_js',
        code: buildRefreshTaskLambdaCode(agentId),
        timeout: 12000,
      },
      metadata: {
        [TASK_EXECUTION_METADATA_KEY]: {
          openWindowedChat: false,
          autoApproveTools: true,
        },
        [LAMBDA_TASK_METADATA_KEY]: {
          mode: 'inline',
          inlineCode: buildRefreshTaskLambdaCode(agentId),
          env: {},
        },
        personalizationRefresh: {
          agentId,
          mode: 'full',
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
    if (!task.id || !isLegacyRefreshTask(task)) {
      continue;
    }
    await executeTaskTool(
      {
        action: 'delete',
        taskId: task.id,
      },
      'UI: Delete legacy personalization refresh task'
    );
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

  const existingTasks = Array.isArray((listResult.tasks as unknown[]) ?? [])
    ? (listResult.tasks as TaskRecord[])
    : [];

  await deleteLegacyRefreshTasks(executeTaskTool, existingTasks);

  const existingTask = findExistingRefreshTask(existingTasks);
  const payload = {
    name: REFRESH_TASK_NAME,
    description: REFRESH_TASK_DESCRIPTION,
    categories: [PERSONALIZATION_REFRESH_CATEGORY],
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
    await executeTaskTool(
      {
        action: 'update',
        taskId: existingTask.id,
        ...payload,
      },
      'UI: Update personalization refresh task'
    );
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

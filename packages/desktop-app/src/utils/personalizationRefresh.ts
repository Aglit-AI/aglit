import { executeTool } from '../hooks/useToolsAPI';

export const MYRA_PERSONALIZATION_AGENT_ID = 'myra-personalization';

export type PersonalizationRefreshKind = 'background' | 'music' | 'tasks';

type RunPersonalizationRefreshOptions = {
  kind: PersonalizationRefreshKind;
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
  categories?: string[];
};

const PERSONALIZATION_REFRESH_CATEGORY = 'personalization-refresh';
const TASK_EXECUTION_METADATA_KEY = 'taskExecution';
const LAMBDA_TASK_METADATA_KEY = 'lambdaTask';

const buildBackgroundRefreshPrompt = (agentId: string): string =>
  `Refresh only the chat-page backgrounds for agent "${agentId}". ` +
  'Do not create tasks. Do not create music. Do not change theme, fonts, or colors. ' +
  'Generate/export exactly 5 background items and finish by calling p1_system action="update_home_background" with the full items list. ' +
  'Favor real local personal photos first from the normal dedicated pictures folders on the current OS. On Windows, prioritize Pictures\\\\iCloud Photos\\\\Photos, Pictures\\\\Camera Roll, Pictures, and OneDrive\\\\Pictures. On macOS, prioritize ~/Pictures, ~/Pictures/Photos Library.photoslibrary/originals, and ~/Pictures/Photos Library.photoslibrary/resources/proxies. ' +
  'If the original iCloud Photos files on Windows exist but fail to open/read, immediately pivot to the local iCloud thumbnail caches at LocalAppData\\\\Packages\\\\AppleInc.iCloud_nzyj5cx40ttqa\\\\LocalCache\\\\Local\\\\Apple Inc\\\\iCloudPhotoLibrary\\\\ThumbsHigh and then ThumbsLow before considering Downloads/Desktop. ' +
  'Do not use Downloads or Desktop as primary personal-photo sources. Only fall back to Downloads/Desktop if the real photo libraries above produce nothing usable. ' +
  'Use p1_file search with an explicit path for each photo directory, one directory at a time, with file_pattern `*.{jpg,jpeg,png,webp,heic}`. Do not do a broad working-directory search. ' +
  'Search order must respect OS-specific dedicated picture folders first. Windows order: 1) Pictures\\\\iCloud Photos\\\\Photos 2) Pictures\\\\Camera Roll 3) Pictures 4) OneDrive\\\\Pictures 5) LocalAppData\\\\Packages\\\\AppleInc.iCloud_nzyj5cx40ttqa\\\\LocalCache\\\\Local\\\\Apple Inc\\\\iCloudPhotoLibrary\\\\ThumbsHigh 6) LocalAppData\\\\Packages\\\\AppleInc.iCloud_nzyj5cx40ttqa\\\\LocalCache\\\\Local\\\\Apple Inc\\\\iCloudPhotoLibrary\\\\ThumbsLow 7) only then Downloads/Desktop. macOS order: 1) ~/Pictures/Photos Library.photoslibrary/originals 2) ~/Pictures 3) ~/Pictures/Photos Library.photoslibrary/resources/proxies 4) only then Downloads/Desktop. ' +
  'If personal photos are found in the real photo libraries, inspect at least 3 specific local files with p1_file view before generating anything, and base the image prompts on what you actually see in those photos rather than filenames alone. ' +
  'Prioritize recency: sort or choose candidate photos by most recent modified/created time first, and strongly prefer recent personal photos over random old archive shots unless the recent options are unusable. ' +
  'If personal photos are available, at least 3 of the 5 saved backgrounds must be based on them, and at least 1 saved background should be an actual user photo or a very light edit. ' +
  'Do not count downloaded memes, generated images, wallpapers, or app assets as personal photos when real library photos are available. ' +
  'Treat the iCloud thumbnail caches as real personal-photo sources when the original synced files are not readable. ' +
  'Use a strong mix: at least 1 lightly edited real photo, at least 2 stylized remixes, and at least 1 context-driven option using time, weather, or current activity when available. At least 2 photo-based outputs must apply a clearly visible ChatGPT effect/remix treatment while keeping the person or scene recognizable. Make variations intentionally different from each other instead of minor prompt tweaks, and when a source photo would be stronger as motion, consider a Grok animation variant. ' +
  'Quality bar: this run is not successful unless the final saved set includes at least 2 actual web-tool remixes and at least 1 of those is from ChatGPT specifically. Direct untouched photos do not count toward that remix quota. ' +
  'When ChatGPT is used for the visual, prefer higher-quality fullscreen-friendly results, reject blurry or low-detail renders, and download the sharpest result available before saving it. Do not settle for a crop, slight color tweak, or simple cleanup when the prompt calls for a cool edit. ' +
  'If custom_web_chatgpt or custom_web_grok fails because of auth, permissions, blocked browser access, unsupported action, or a similar tool/runtime error, try one recovery path only if the tool gives a continuation or login hint. If the remix tool is still unavailable, stop and report the specific blocker instead of filling the 5 slots with plain local photos. Do not call update_home_background with a fallback-only plain-photo set when the remix quota was not met. ' +
  'For every saved background item, include provider when known. For every ChatGPT or Grok remix/edit, also include source="generated" or source="photo_edit" correctly. For any background derived from a real user photo, pass originalPhotoFilePath with the local source photo path to update_home_background. When you know a concise place name from the photo context, album/path context, visible landmark, or tool metadata, also pass locationLabel. Keep prompt concise because the UI may show it, and make it describe the final visual rather than internal tool chatter. ' +
  'Finish with downloaded local files only, not remote URLs. ' +
  'After applying the backgrounds, inspect the visible Aglit chat page with p1_desktop and revise once if the background still looks generic, empty, or unreadable behind chat content. Do not claim visual verification succeeded unless the actual chat canvas was visible in the inspection.';

const buildMusicRefreshPrompt = (agentId: string): string =>
  `Refresh only the chat-page music pack for agent "${agentId}". ` +
  'Do not create tasks. Do not create backgrounds. Do not change theme, fonts, or colors. ' +
  'Generate or download exactly 5 music items and finish by calling p1_system action="update_home_music" with the full items list. ' +
  'Use Suno search first, then generate only when search quality is weak or coverage is missing. ' +
  'Use Spotify only as a taste nudge when the supported tool actions help. Prefer playlist search and Discovery Weekly tracks when available. ' +
  'Ground the picks in current user interests from recent chats, opened apps, recent files, and available Spotify context. Avoid generic tracks. ' +
  'For generated Suno tracks, preserve the actual Suno song title and album art whenever available. Use albumArtFilePath or albumArtUrl, never thumbnailFilePath. ' +
  'Never save generic filenames like "suno-audio" as final titles. ' +
  'If no playable music can be produced, explicitly call update_home_music with items: []. ' +
  'After applying music, inspect the visible Aglit chat page with p1_desktop and revise once if the music area still looks empty or the saved metadata is weak.';

const buildTaskRefreshPrompt = (agentId: string): string =>
  `Refresh only the proactive suggested tasks for agent "${agentId}". ` +
  'Do not create backgrounds. Do not create music. Do not change theme, fonts, or colors. ' +
  'Create exactly 5 proactive ephemeral native-browser link tasks that are most likely to be clicked right now. ' +
  'Use current user signals from recent chats, opened apps, recent browsing-related context from available custom tools, and recent local files. ' +
  'Make titles detailed, specific, and action-worthy. Good examples: "Finish deleting duplicate iCloud photos", "Finish logging in to Steam", "Resume the product page you kept revisiting". Bad examples: "Continue research", "Top headlines", "Weather details". ' +
  'Prioritize concrete video, shopping, news, weather, and pending-account-setup opportunities only when they are actually relevant to this user. ' +
  'Use p1_task action="create_ephemeral_native_link_task" only. Set source="personalization" on every task so the UI can identify refreshed suggestions. Include imageUrl when you have a strong preview. ' +
  'For weather tasks, include same-day location, temperature, and condition in the title. ' +
  'Rank candidate tasks by likely click-through and publish only the top 5.';

const buildPersonalizationRefreshPrompt = (
  kind: PersonalizationRefreshKind,
  agentId: string
): string => {
  switch (kind) {
    case 'background':
      return buildBackgroundRefreshPrompt(agentId);
    case 'music':
      return buildMusicRefreshPrompt(agentId);
    case 'tasks':
      return buildTaskRefreshPrompt(agentId);
    default:
      return '';
  }
};

const getRefreshTaskName = (kind: PersonalizationRefreshKind): string => {
  switch (kind) {
    case 'background':
      return 'Refresh personalized background';
    case 'music':
      return 'Refresh personalized music';
    case 'tasks':
      return 'Refresh suggested tasks';
    default:
      return 'Refresh personalization';
  }
};

const getRefreshTaskDescription = (kind: PersonalizationRefreshKind): string => {
  switch (kind) {
    case 'background':
      return 'Ask Myra to generate a fresh set of personalized backgrounds.';
    case 'music':
      return 'Ask Myra to generate or collect a fresh personalized music queue.';
    case 'tasks':
      return 'Ask Myra to generate a fresh set of proactive suggested tasks.';
    default:
      return 'Ask Myra to refresh personalization.';
  }
};

const hasCategory = (task: TaskRecord, category: string): boolean =>
  Array.isArray(task.categories) &&
  task.categories.some(
    value => typeof value === 'string' && value.trim().toLowerCase() === category.toLowerCase()
  );

const findExistingRefreshTask = (
  tasks: TaskRecord[],
  kind: PersonalizationRefreshKind
): TaskRecord | null =>
  tasks.find(
    task => hasCategory(task, PERSONALIZATION_REFRESH_CATEGORY) && hasCategory(task, kind)
  ) ?? null;

const buildRefreshTaskLambdaCode = (
  kind: PersonalizationRefreshKind,
  agentId: string
): string => `const personalizationAgentId = ${JSON.stringify(MYRA_PERSONALIZATION_AGENT_ID)};
const targetAgentId = ${JSON.stringify(agentId)};
const message = ${JSON.stringify(buildPersonalizationRefreshPrompt(kind, agentId))};
const summary = ${JSON.stringify(`${getRefreshTaskName(kind)} started.`)};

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

const buildRefreshTaskSequence = (kind: PersonalizationRefreshKind, agentId: string) => ({
  tool: {
    id: `personalization-refresh-${kind}`,
    type: 'call-tool' as const,
    label: getRefreshTaskName(kind),
    description: getRefreshTaskDescription(kind),
    config: {
      toolId: 'p1_system',
      arguments: {
        action: 'execute_app_js',
        code: buildRefreshTaskLambdaCode(kind, agentId),
        timeout: 12000,
      },
      metadata: {
        [TASK_EXECUTION_METADATA_KEY]: {
          openWindowedChat: false,
          autoApproveTools: true,
        },
        [LAMBDA_TASK_METADATA_KEY]: {
          mode: 'inline',
          inlineCode: buildRefreshTaskLambdaCode(kind, agentId),
          env: {},
        },
        personalizationRefresh: {
          kind,
          agentId,
        },
      },
    },
  },
});

async function ensureRefreshTask(
  kind: PersonalizationRefreshKind,
  agentId: string
): Promise<string> {
  const listResult = await executeTool({
    toolName: 'p1_task',
    args: {
      action: 'list',
    },
    x_aglit_ai_tool_reason: `UI: Find existing ${kind} personalization refresh task`,
  });

  const existingTasks = Array.isArray((listResult.data as { tasks?: unknown[] } | undefined)?.tasks)
    ? (((listResult.data as { tasks?: unknown[] }).tasks ?? []) as TaskRecord[])
    : [];
  const existingTask = findExistingRefreshTask(existingTasks, kind);
  const payload = {
    name: getRefreshTaskName(kind),
    description: getRefreshTaskDescription(kind),
    categories: ['internal', PERSONALIZATION_REFRESH_CATEGORY, kind],
    status: 'draft' as const,
    trigger: [
      {
        type: 'scenario' as const,
        scenarioId: `personalization-refresh-${kind}`,
      },
    ],
    sequence: buildRefreshTaskSequence(kind, agentId),
  };

  if (existingTask?.id) {
    const updateResult = await executeTool({
      toolName: 'p1_task',
      args: {
        action: 'update',
        taskId: existingTask.id,
        ...payload,
      },
      x_aglit_ai_tool_reason: `UI: Update ${kind} personalization refresh task`,
    });
    if (!updateResult.success) {
      throw new Error(updateResult.error || `Failed to update ${kind} refresh task.`);
    }
    return existingTask.id;
  }

  const createResult = await executeTool({
    toolName: 'p1_task',
    args: {
      action: 'create',
      ...payload,
    },
    x_aglit_ai_tool_reason: `UI: Create ${kind} personalization refresh task`,
  });
  if (!createResult.success) {
    throw new Error(createResult.error || `Failed to create ${kind} refresh task.`);
  }
  const createdTaskId = (
    (createResult.data as { task?: { id?: string } } | undefined)?.task?.id ?? ''
  ).trim();
  if (!createdTaskId) {
    throw new Error(`Failed to resolve ${kind} refresh task id.`);
  }
  return createdTaskId;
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
  kind,
  agentId,
}: RunPersonalizationRefreshOptions): Promise<RunPersonalizationRefreshResult> {
  const taskId = await ensureRefreshTask(kind, agentId);
  const runResult = await executeTool({
    toolName: 'p1_task',
    args: {
      action: 'run',
      taskId,
    },
    x_aglit_ai_tool_reason: `UI: Run ${kind} personalization refresh task`,
  });
  if (!runResult.success) {
    throw new Error(runResult.error || `Failed to run ${kind} refresh task.`);
  }

  const runId = String((runResult.data as { runId?: string } | undefined)?.runId ?? '').trim();
  if (!runId) {
    throw new Error(`Failed to resolve ${kind} refresh run id.`);
  }

  const sessionId = extractTaskChatSessionId(runResult.data);

  return {
    taskId,
    runId,
    sessionId,
    data: runResult.data,
  };
}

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
};

const PERSONALIZATION_REFRESH_CATEGORY = 'personalization-refresh';
const TASK_EXECUTION_METADATA_KEY = 'taskExecution';
const LAMBDA_TASK_METADATA_KEY = 'lambdaTask';
const REFRESH_TASK_NAME = 'Refresh personalization';
const REFRESH_TASK_DESCRIPTION =
  'Ask Myra to refresh personalized backgrounds, music, and suggestions in one pass.';
const LEGACY_PERSONALIZATION_REFRESH_KINDS = ['background', 'music', 'tasks'] as const;

const buildPersonalizationRefreshPrompt = (agentId: string): string =>
  `Refresh the full chat-page personalization for agent "${agentId}" in one serialized run. ` +
  'Do not change theme, fonts, or colors. Do not split this into separate runs. ' +
  'Work one slice at a time in this exact order: 1) backgrounds 2) music 3) proactive tasks. Do not work on multiple slices in parallel. ' +
  'Keep a small working set and add or update one thing at a time so you do not overwhelm yourself or the UI with too many half-finished ideas. ' +
  'Background slice: generate/export exactly 5 background items and finish that slice by calling p1_system action="update_home_background" with the full items list before starting music. ' +
  'Favor real local personal photos first from the normal dedicated pictures folders on the current OS. On Windows, prioritize Pictures\\\\iCloud Photos\\\\Photos, Pictures\\\\Camera Roll, Pictures, and OneDrive\\\\Pictures. On macOS, prioritize ~/Pictures, ~/Pictures/Photos Library.photoslibrary/originals, and ~/Pictures/Photos Library.photoslibrary/resources/proxies. ' +
  'If the original iCloud Photos files on Windows exist but fail to open/read, immediately pivot to the local iCloud thumbnail caches at LocalAppData\\\\Packages\\\\AppleInc.iCloud_nzyj5cx40ttqa\\\\LocalCache\\\\Local\\\\Apple Inc\\\\iCloudPhotoLibrary\\\\ThumbsHigh and then ThumbsLow. ' +
  'Do not use Downloads or Desktop as personal-photo sources unless the user explicitly asked for files from those folders. ' +
  'Use p1_file search with an explicit path for each photo directory, one directory at a time, with file_pattern `*.{jpg,jpeg,png,webp,heic}`. Do not do a broad working-directory search. ' +
  'Search order must respect OS-specific dedicated picture folders first. Windows order: 1) Pictures\\\\iCloud Photos\\\\Photos 2) Pictures\\\\Camera Roll 3) Pictures 4) OneDrive\\\\Pictures 5) LocalAppData\\\\Packages\\\\AppleInc.iCloud_nzyj5cx40ttqa\\\\LocalCache\\\\Local\\\\Apple Inc\\\\iCloudPhotoLibrary\\\\ThumbsHigh 6) LocalAppData\\\\Packages\\\\AppleInc.iCloud_nzyj5cx40ttqa\\\\LocalCache\\\\Local\\\\Apple Inc\\\\iCloudPhotoLibrary\\\\ThumbsLow. macOS order: 1) ~/Pictures/Photos Library.photoslibrary/originals 2) ~/Pictures 3) ~/Pictures/Photos Library.photoslibrary/resources/proxies. ' +
  'If personal photos are found in the real photo libraries, inspect at least 3 specific local files with p1_file view before generating anything, and base the image prompts on what you actually see in those photos rather than filenames alone. ' +
  'Do not publish generic prompt text like "make a new background from a photo". The saved prompt/title must describe the actual finished visual concept in a way that feels impressive and specific. ' +
  'Prioritize recency: strongly prefer recent personal photos over random old archive shots unless the recent options are unusable. ' +
  'If personal photos are available, at least 3 of the 5 saved backgrounds must be based on them, and at least 1 saved background should be an actual user photo or a very light edit. ' +
  'Do not count downloaded memes, generated images, wallpapers, or app assets as personal photos when real library photos are available. Treat the iCloud thumbnail caches as real personal-photo sources when the original synced files are not readable. ' +
  'Use a strong mix: at least 1 lightly edited real photo, at least 2 stylized remixes, and at least 1 context-driven option using time, weather, or current activity when available. At least 2 photo-based outputs must apply a clearly visible ChatGPT effect/remix treatment while keeping the person or scene recognizable. Make variations intentionally different from each other instead of minor prompt tweaks, and when a source photo would be stronger as motion, consider a Grok animation variant. ' +
  'Quality bar: the background slice is not successful unless the final saved set includes at least 2 actual web-tool remixes and at least 1 of those is from ChatGPT specifically. Direct untouched photos do not count toward that remix quota. ' +
  'When ChatGPT is used for the visual, prefer higher-quality fullscreen-friendly results, reject blurry or low-detail renders, and download the sharpest result available before saving it. Aim for wow-worthy transformations that still feel grounded in the user photo. Avoid generic wallpaper aesthetics. ' +
  'If custom_web_chatgpt or custom_web_grok fails because of auth, permissions, blocked browser access, unsupported action, or a similar tool/runtime error, try one recovery path only if the tool gives a continuation or login hint. If the remix tool is still unavailable, stop and report the specific blocker instead of filling the set with plain local photos. ' +
  'For every saved background item, include provider when known. For every ChatGPT or Grok remix/edit, also include source="generated" or source="photo_edit" correctly. For any background derived from a real user photo, pass originalPhotoFilePath with the local source photo path to update_home_background. When you know a concise place name from the photo context, album/path context, visible landmark, or tool metadata, also pass locationLabel. Keep prompt concise because the UI may show it, and make it describe the final visual rather than internal tool chatter. Finish with downloaded local files only, not remote URLs. ' +
  'After applying backgrounds, inspect the visible Aglit chat page with p1_desktop and revise once if the background still looks generic, empty, or unreadable behind chat content. Do not claim visual verification succeeded unless the actual chat canvas was visible in the inspection. ' +
  'Music slice: after the backgrounds are saved, generate or download exactly 5 music items and finish that slice by calling p1_system action="update_home_music" with the full items list before starting proactive tasks. ' +
  'Use Suno search first, then generate only when search quality is weak or coverage is missing. At least 3 of the 5 final picks should feel like songs made specifically for this user rather than generic catalog filler unless strong evidence says otherwise. ' +
  'Use Spotify only as a taste nudge when the supported tool actions help. Prefer playlist search and Discovery Weekly tracks when available. Ground the picks in current user interests from recent chats, opened apps, and available Spotify context. Avoid generic tracks. ' +
  'Do not mine Downloads, Desktop, or generic filesystem audio caches for music picks unless the user explicitly asked for those folders or there is clear evidence they intentionally created or saved a specific track there for reuse. Do not treat random recent local audio files as personalization by default. Prefer named songs, playlists, artists, listening context, active media apps, or strong chat history signals first. ' +
  'For generated Suno tracks, preserve the actual Suno song title and album art whenever available. Use albumArtFilePath or albumArtUrl, never thumbnailFilePath. Never save generic filenames like "suno-audio" as final titles. If Suno metadata is weak, regenerate or rename based on the actual concept before saving. ' +
  'The resulting music cards should read like gifts, for example "Play this late-night coding song I made for you" or "Play this Sunday reset song I made for you", not like file-management output. ' +
  'If no playable music can be produced, explicitly call update_home_music with items: []. After applying music, inspect the visible Aglit chat page with p1_desktop and revise once if the music area still looks empty or the saved metadata is weak. ' +
  'Task slice: after music is saved, create up to 10 proactive ephemeral tasks that are most likely to be clicked right now. Add them one at a time. After each task, reassess whether the next one is still genuinely strong, and stop early instead of creating filler. ' +
  'Use current user signals from recent chats, opened apps, recent browsing-related context from available custom tools, and grounded service context such as Spotify, Libby, streaming or watch history, or shopping follow-ups. ' +
  'Do not scan Downloads or Desktop for generic clues unless the user explicitly asked for those folders or there is strong evidence a specific book, PDF, video, or song there is something they intended to resume. ' +
  'When you have a concrete song, playlist, mix, episode, clip, local media file, book, audiobook, reading queue, or watch-later signal, prefer a resume-style task over a generic link task. ' +
  'For music playback, use p1_task action="create_ephemeral_play_music_task". If the target is Spotify, use an HTTPS open.spotify.com URL so the task works on both macOS and Windows. ' +
  'Use p1_task action="create_ephemeral_play_video_task" only when personalization evidence shows the user already intended to watch or resume something specific. Good examples: continue a partially watched video, reopen a YouTube clip they kept revisiting, resume a saved course or video, or reopen a local media file they were using. Do not invent generic "play a video" tasks. ' +
  'Apply the same idea to reading: if the user appears to be in the middle of a book, article queue, audiobook, or library workflow, create a concrete resume task that helps them pick it back up. Check for services like Libby when relevant. ' +
  'Use p1_task action="create_ephemeral_native_link_task" only for non-playback links. Make titles detailed, specific, and action-worthy. Prefer concrete resume titles such as "Watch the next episode of Severance", "Continue the audiobook you started in Libby", or "Play the coding mix you were just listening to". ' +
  'Good examples: "Finish deleting duplicate iCloud photos", "Finish logging in to Steam", "Resume the product page you kept revisiting", "Resume the Libby book you were checking out". Bad examples: "Continue research", "Top headlines", "Weather details", "Play a video about the biggest story right now". ' +
  'Prioritize concrete playable music, playable video, shopping, news, weather, and pending-account-setup opportunities only when they are actually relevant to this user. Set source="personalization" on every task so the UI can identify refreshed suggestions. Include imageUrl when you have a strong preview. For weather tasks, include same-day location, temperature, and condition in the title.';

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
  `const personalizationAgentId = ${JSON.stringify(MYRA_PERSONALIZATION_AGENT_ID)};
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

  const existingTask = findExistingRefreshTask(existingTasks);
  const payload = {
    name: REFRESH_TASK_NAME,
    description: REFRESH_TASK_DESCRIPTION,
    categories: ['internal', PERSONALIZATION_REFRESH_CATEGORY],
    status: 'draft' as const,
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
  const taskId = await ensureRefreshTask(agentId);
  const runResult = await executeTool({
    toolName: 'p1_task',
    args: {
      action: 'run',
      taskId,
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

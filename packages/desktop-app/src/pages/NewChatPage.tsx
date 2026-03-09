import { AnchoredDialog } from '@/components/AnchoredDialog';
import { AglitCardRail, type AglitCardRailItem } from '@/components/aglit/AglitCardRail';
import { AglitPageHeader } from '@/components/aglit/AglitPageHeader';
import { AglitSelector, toPrimaryWorkspaceName } from '@/components/aglit/AglitSelector';
import { ROOT_AGENT_ID } from '@/components/chat/dialog/types';
import { LiveStreamWindow } from '@/components/chat/live-stream/LiveStreamWindow';
import {
  SKETCH_APP_ID,
  SKETCH_APP_NAME,
  SKETCH_WINDOW_NAME,
  createSketchCanvasId,
} from '@/components/chat/sketch/sketchConstants';
import { getScopedPackageResourceUrl } from '@/config/api';
import { useActiveSessionsStream } from '@/hooks/useActiveSessionsStream';
import { useAglitWorkspace } from '@/hooks/useAglitWorkspace';
import { useHomePersonalization } from '@/hooks/useHomePersonalization';
import { type Task as UITask, useRunTask, useTasks, useUpdateTask } from '@/hooks/useTasks';
import {
  MYRA_PERSONALIZATION_AGENT_ID,
  ensurePersonalizationRefreshTask,
  runPersonalizationRefresh,
} from '@/personalization/personalization-tasks';
import { matchesWorkspace, resolveManagedTaskSource } from '@/utils/aglitWorkspace';

import React from 'react';

import type {
  HomeBackgroundPersonalization,
  HomeMusicPersonalization,
  HomePersonalization,
  HomePersonalizationTheme,
  LiveStream,
  SessionTodoItem,
} from '@aglit-ai/types';
import { ListTodo, Loader2, RefreshCw, Sparkles } from 'lucide-react';

import { chatAPI } from '../api/chat-api';
import { ChatDialog } from '../components/chat/dialog/ChatDialog';
import { HomePersonalizationPanel } from '../components/chat/dialog/HomePersonalizationPanel';
import type { AttachmentPayload } from '../components/chat/dialog/useChatDialogController';
import { NewChatComposer } from '../components/chat/new-chat/NewChatComposer';
import {
  type SampledLibraryPhoto,
  buildSuggestionFeedBatch,
  sampleLibraryPhotos,
} from '../components/chat/new-chat/newChatSuggestions';
import {
  PENDING_NEW_CHAT_SESSION_KEY,
  normalizeTodos,
} from '../components/chat/new-chat/newChatUtils';
import { TodoListDialog } from '../components/chat/shared/TodoListDialog';
import { p1_chatTools, p1_todoTools } from '../generated/tool-client';
import { useToast } from '../hooks/useToast';
import { useAgentStore } from '../stores/agentStore';
import { useAglitAccessStore } from '../stores/aglitAccessStore';
import { type PendingAttachmentState, useAttachmentStore } from '../stores/attachmentStore';
import { useLiveStreamStore } from '../stores/liveStreamStore';
import { usePageStore } from '../stores/pageStore';
import { useSessionHistoryStore } from '../stores/sessionHistoryStore';
import { useSessionStreamingStore } from '../stores/sessionStreamingStore';
import {
  getChatLaunchError,
  getChatLaunchSessionId,
  resolveLatestChatSessionId,
} from '../utils/chatLaunchResult';
import { navigateToRemoteScopedChatSession } from '../utils/remoteScopedNavigation';
import { resolveSessionAssetSrc } from '../utils/sessionAssetUtils';

const readTaskPreviewString = (
  record: Record<string, unknown> | null | undefined,
  key: string
): string | undefined =>
  record && typeof record[key] === 'string' && (record[key] as string).trim().length > 0
    ? (record[key] as string).trim()
    : undefined;

const extractTaskPreviewMetadata = (
  task: Record<string, unknown>
): { title?: string; subtitle?: string; imageUrl?: string } => {
  const sequence =
    task.sequence && typeof task.sequence === 'object'
      ? (task.sequence as Record<string, unknown>)
      : null;
  const tool =
    sequence?.tool && typeof sequence.tool === 'object'
      ? (sequence.tool as Record<string, unknown>)
      : null;
  const config =
    tool?.config && typeof tool.config === 'object'
      ? (tool.config as Record<string, unknown>)
      : null;
  const metadata =
    config?.metadata && typeof config.metadata === 'object'
      ? (config.metadata as Record<string, unknown>)
      : null;
  const preview =
    metadata?.uiPreview && typeof metadata.uiPreview === 'object'
      ? (metadata.uiPreview as Record<string, unknown>)
      : null;

  return {
    title: readTaskPreviewString(preview, 'title'),
    subtitle:
      readTaskPreviewString(preview, 'subtitle') || readTaskPreviewString(preview, 'source'),
    imageUrl: readTaskPreviewString(preview, 'imageUrl'),
  };
};

const getLocalIsoDate = (value = new Date()): string => {
  const year = value.getFullYear();
  const month = `${value.getMonth() + 1}`.padStart(2, '0');
  const day = `${value.getDate()}`.padStart(2, '0');
  return `${year}-${month}-${day}`;
};

const getTimeTrigger = (task: UITask) =>
  task.trigger.find(trigger => trigger.type === 'time') ?? null;
const getNonTimeTriggers = (task: UITask) =>
  task.trigger.filter(trigger => trigger.type !== 'time');

const isDailySixAmTrigger = (task: UITask): boolean => {
  const trigger = getTimeTrigger(task);
  return trigger?.frequency === 'daily' && trigger.timeOfDay === '06:00';
};

const buildDailySixAmTrigger = (task: UITask, options?: { runOnNextAvailability?: boolean }) => {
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

const removeTimeTriggers = (task: UITask) => getNonTimeTriggers(task);

const isPersonalizationRefreshTask = (task: UITask): boolean =>
  task.isSystemTask === true &&
  typeof task.systemTaskKey === 'string' &&
  task.systemTaskKey.trim().toLowerCase() === 'personalization-refresh';

const EXCLUDED_SUGGESTION_TASK_TITLES = new Set([
  'continue pending research',
  'continue pending task',
  'continue previous task',
]);

const BANNED_SUGGESTION_TASK_TITLE_PATTERNS = [
  /^play my latest local video$/i,
  /^play a video about the biggest story right now$/i,
  /^play (a |the )?video\b/i,
  /^watch (a |the )?video\b/i,
  /^top headlines$/i,
  /^weather details$/i,
  /biggest story right now/i,
  /latest local video/i,
];

const INITIAL_SUGGESTION_BATCH_COUNT = 2;
const SUGGESTION_BATCH_PHOTO_COUNT = 8;
const MAX_SUGGESTION_FEED_ITEMS = 72;

const REQUEST_STYLE_TASK_KEYWORDS = [
  'brief',
  'digest',
  'summary',
  'recap',
  'update',
  'report',
  'plan',
  'checklist',
  'agenda',
  'timeline',
  'overview',
];

const isVagueSuggestionTaskTitle = (value: string): boolean => {
  const normalized = value.trim().toLowerCase();
  if (!normalized) {
    return true;
  }
  if (EXCLUDED_SUGGESTION_TASK_TITLES.has(normalized)) {
    return true;
  }
  if (BANNED_SUGGESTION_TASK_TITLE_PATTERNS.some(pattern => pattern.test(normalized))) {
    return true;
  }
  if (
    /^(play|watch|open)\b/.test(normalized) &&
    !/\b(episode|season|song|album|playlist|mix|track|audiobook|book|libby|pdf|download|spotify|youtube|netflix|hulu|max|prime|disney|podcast)\b/.test(
      normalized
    )
  ) {
    return true;
  }
  return (
    [
      /\bcontinue\b/,
      /\bresume\b/,
      /\bpending\b/,
      /\bprevious\b/,
      /\bfollow[\s-]?up\b/,
      /\bresearch\b/,
      /\btask\b/,
    ].filter(pattern => pattern.test(normalized)).length >= 2
  );
};

const toTaskSuggestionPrompt = (value: string): string | null => {
  const normalized = value.trim().replace(/[.?!]+$/g, '');
  if (!normalized) {
    return null;
  }
  const lower = normalized.toLowerCase();
  if (
    lower.startsWith('get me ') ||
    lower.startsWith('give me ') ||
    lower.startsWith('show me ') ||
    lower.startsWith('create ') ||
    lower.startsWith('make ') ||
    lower.startsWith('summarize ') ||
    lower.startsWith('turn ') ||
    lower.startsWith('listen ')
  ) {
    return normalized.charAt(0).toUpperCase() + normalized.slice(1);
  }
  if (/\btab\b|\bwindow\b|\bagent\b|\bworkflow\b|\btool\b|\bprovider\b|\bgemini\b/.test(lower)) {
    return null;
  }
  if (!REQUEST_STYLE_TASK_KEYWORDS.some(keyword => lower.includes(keyword))) {
    return null;
  }
  if (lower.startsWith('a ') || lower.startsWith('an ') || lower.startsWith('the ')) {
    return `Get me ${lower}`;
  }
  return `Get me a ${lower}`;
};

const inferImageMimeType = (filePath: string): string => {
  const normalized = filePath.toLowerCase();
  if (normalized.endsWith('.png')) {
    return 'image/png';
  }
  if (normalized.endsWith('.webp')) {
    return 'image/webp';
  }
  return 'image/jpeg';
};

const fileNameFromPath = (filePath: string): string => {
  const normalized = filePath.replace(/\\/g, '/');
  const lastSegment = normalized.split('/').pop()?.trim();
  return lastSegment && lastSegment.length > 0 ? lastSegment : 'attachment';
};

const resolveWorkspaceTaskIconUrl = (
  workspace: ReturnType<typeof useAglitWorkspace>['selectedWorkspace']
): string | undefined => {
  if (workspace.kind !== 'reference') {
    return undefined;
  }
  const rawLogo = workspace.companyLogoUrl?.trim() || '';
  const referenceId = workspace.referenceId?.trim() || '';
  if (!rawLogo || !referenceId) {
    return undefined;
  }
  return getScopedPackageResourceUrl(
    `/system/package-resources/references/${encodeURIComponent(referenceId)}/icon`,
    referenceId
  );
};

const decodeDataUrlToFile = (dataUrl: string, fileName: string, fallbackMimeType: string): File => {
  const match = dataUrl.match(/^data:([^;,]+)?(?:;charset=[^;,]+)?;base64,(.+)$/i);
  if (!match) {
    throw new Error('Unsupported sampled photo payload');
  }
  const [, mimeTypeGroup, base64] = match;
  const mimeType =
    typeof mimeTypeGroup === 'string' && mimeTypeGroup.trim().length > 0
      ? mimeTypeGroup.trim()
      : fallbackMimeType;
  const binary = window.atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return new File([bytes], fileName, { type: mimeType });
};

const mergeSampledPhotoLists = (
  ...lists: Array<readonly SampledLibraryPhoto[] | null | undefined>
): SampledLibraryPhoto[] => {
  const merged: SampledLibraryPhoto[] = [];
  const seen = new Set<string>();
  for (const list of lists) {
    for (const photo of list ?? []) {
      const key = `${photo.filePath}::${photo.assetUrl}`.trim().toLowerCase();
      if (!key || seen.has(key)) {
        continue;
      }
      seen.add(key);
      merged.push(photo);
    }
  }
  return merged.slice(0, 40);
};

export const NewChatPage = React.memo(function NewChatPage() {
  const { error: showError, success: showSuccess } = useToast();
  useActiveSessionsStream(true);
  const agents = useAgentStore(state => state.agents);
  const setCurrentView = usePageStore(state => state.setCurrentView);
  const loadRecentConversations = useSessionHistoryStore(state => state.loadRecentConversations);
  const activeSessions = useSessionStreamingStore(state => state.activeSessions);
  const activeAglitAccess = useAglitAccessStore(state => state.activeAccess);
  const forcedReferenceId = React.useMemo(() => {
    const activeReferenceId = activeAglitAccess?.referenceId?.trim();
    if (activeReferenceId) {
      return activeReferenceId;
    }
    if (typeof window === 'undefined') {
      return null;
    }
    const queryValue = new URLSearchParams(window.location.search).get('aglitReferenceId');
    return typeof queryValue === 'string' && queryValue.trim().length > 0
      ? queryValue.trim()
      : null;
  }, [activeAglitAccess?.referenceId]);
  const { data: tasks = [] } = useTasks();
  const runTaskMutation = useRunTask();
  const updateTaskMutation = useUpdateTask();
  const {
    canShowWorkspaceSelector,
    refreshing: refreshingWorkspaces,
    refreshWorkspaces,
    workspaces,
    selectedWorkspace,
    setSelectedWorkspaceId,
  } = useAglitWorkspace({ forcedReferenceId });
  const selectedAssistantId = React.useMemo(() => {
    if (selectedWorkspace.kind === 'reference') {
      return selectedWorkspace.primaryAssistantAgentId || ROOT_AGENT_ID;
    }
    return selectedWorkspace.primaryAssistantAgentId || ROOT_AGENT_ID;
  }, [selectedWorkspace]);
  const selectedAssistant = React.useMemo(
    () => agents.find(agent => agent.id === selectedAssistantId) || null,
    [agents, selectedAssistantId]
  );
  const agentId = selectedAssistant?.id || selectedAssistantId || ROOT_AGENT_ID;
  const agentDisplayName = selectedWorkspace.primaryAssistantName;
  const agentDescription = selectedWorkspace.primaryAssistantShortDescription;
  const workspaceDisplayName = React.useMemo(
    () => toPrimaryWorkspaceName(selectedWorkspace),
    [selectedWorkspace]
  );
  const chatTitle =
    selectedWorkspace.kind === 'reference'
      ? workspaceDisplayName.toLowerCase() === agentDisplayName.toLowerCase() ||
        (selectedWorkspace.companyName &&
          agentDisplayName
            .toLowerCase()
            .includes(`(${selectedWorkspace.companyName.trim().toLowerCase()})`))
        ? `Chat with ${agentDisplayName}`
        : `Chat with ${agentDisplayName} (${workspaceDisplayName})`
      : `Chat with ${agentDisplayName}`;
  const scopedTasks = React.useMemo(
    () =>
      tasks.filter(
        task =>
          task.isSystemTask !== true &&
          matchesWorkspace(resolveManagedTaskSource(task), selectedWorkspace)
      ),
    [selectedWorkspace, tasks]
  );
  const homeTasks = React.useMemo(() => {
    const statusRank: Record<string, number> = { active: 0, draft: 1, paused: 2 };
    return [...scopedTasks].sort((a, b) => {
      const rankDiff = (statusRank[a.status] ?? 99) - (statusRank[b.status] ?? 99);
      if (rankDiff !== 0) {
        return rankDiff;
      }
      return (a.name || '').localeCompare(b.name || '');
    });
  }, [scopedTasks]);
  const personalizationRefreshTask = React.useMemo(
    () => tasks.find(task => isPersonalizationRefreshTask(task)) ?? null,
    [tasks]
  );
  const personalizedGlintDailyEnabled = React.useMemo(
    () =>
      personalizationRefreshTask !== null &&
      personalizationRefreshTask.status === 'active' &&
      isDailySixAmTrigger(personalizationRefreshTask),
    [personalizationRefreshTask]
  );
  const useWorkspaceTaskRailOnly = selectedWorkspace.kind === 'reference';
  const sessionApiConfig = React.useMemo(() => {
    if (!forcedReferenceId) {
      return undefined;
    }
    return {
      buildInitSessionPath: (targetAgentId: string | null | undefined) =>
        targetAgentId ? `/chats/init?agentId=${encodeURIComponent(targetAgentId)}` : null,
      buildStopChatPath: (sessionId: string, _agentId: string) =>
        `/chats/${encodeURIComponent(sessionId)}/stop`,
    };
  }, [forcedReferenceId]);

  const [draft, setDraft] = React.useState('');
  const [draftSessionId, setDraftSessionId] = React.useState<string | null>(null);
  const [initializingSession, setInitializingSession] = React.useState(false);
  const [launchingText, setLaunchingText] = React.useState(false);
  const [launchingVoice, setLaunchingVoice] = React.useState(false);
  const [todoDialogOpen, setTodoDialogOpen] = React.useState(false);
  const [queuedMessages, setQueuedMessages] = React.useState<SessionTodoItem[]>([]);
  const [refreshingSuggestedTasks, setRefreshingSuggestedTasks] = React.useState(false);
  const [personalizeDialogOpen, setPersonalizeDialogOpen] = React.useState(false);
  const [sampledLibraryPhotos, setSampledLibraryPhotos] = React.useState<
    Awaited<ReturnType<typeof sampleLibraryPhotos>>
  >([]);
  const [suggestionRailItems, setSuggestionRailItems] = React.useState<AglitCardRailItem[]>([]);
  const [activeLiveStreamId, setActiveLiveStreamId] = React.useState<string | null>(null);
  const [showChatDialog, setShowChatDialog] = React.useState(false);
  const [chatDialogMode, setChatDialogMode] = React.useState<'text' | 'voice'>('text');
  const [chatDialogInitialMessage, setChatDialogInitialMessage] = React.useState('');
  const [chatDialogInitialAttachments, setChatDialogInitialAttachments] = React.useState<
    AttachmentPayload[] | null
  >(null);
  const [chatDialogInitialAutopilotEnabled, setChatDialogInitialAutopilotEnabled] =
    React.useState(false);
  const [chatDialogAutoLaunch, setChatDialogAutoLaunch] = React.useState(false);
  const [chatDialogKey, setChatDialogKey] = React.useState(0);
  const { personalization: homePersonalization, setPersonalization: setHomePersonalization } =
    useHomePersonalization(agentId);
  const { personalization: myraPersonalization } = useHomePersonalization(
    agentId === MYRA_PERSONALIZATION_AGENT_ID ? agentId : MYRA_PERSONALIZATION_AGENT_ID
  );
  const combinedPersonalization = React.useMemo<HomePersonalization | null>(() => {
    const primary = homePersonalization;
    const fallback = agentId === MYRA_PERSONALIZATION_AGENT_ID ? null : myraPersonalization;

    if (!primary && !fallback) {
      return null;
    }

    const pickRicherList = <T,>(
      first: readonly T[] | undefined,
      second: readonly T[] | undefined,
      score: (item: T) => number
    ): T[] | undefined => {
      if (!first?.length) {
        return second ? [...second] : undefined;
      }
      if (!second?.length) {
        return [...first];
      }
      const firstScore = first.reduce((total, item) => total + score(item), 0);
      const secondScore = second.reduce((total, item) => total + score(item), 0);
      return firstScore >= secondScore ? [...first] : [...second];
    };

    const backgroundScore = (item: HomeBackgroundPersonalization): number =>
      (typeof item.originalPhotoAssetUrl === 'string' &&
      item.originalPhotoAssetUrl.trim().length > 0
        ? 3
        : 0) +
      (typeof item.prompt === 'string' && item.prompt.trim().length > 0 ? 2 : 0) +
      (typeof item.locationLabel === 'string' && item.locationLabel.trim().length > 0 ? 1 : 0);
    const musicScore = (item: HomeMusicPersonalization): number =>
      (typeof item.title === 'string' && item.title.trim().length > 0 ? 3 : 0) +
      (typeof item.prompt === 'string' && item.prompt.trim().length > 0 ? 2 : 0) +
      ((typeof item.albumArtAssetUrl === 'string' && item.albumArtAssetUrl.trim().length > 0) ||
      (typeof item.albumArtUrl === 'string' && item.albumArtUrl.trim().length > 0)
        ? 1
        : 0);

    const resolvedBackgrounds = pickRicherList(
      primary?.backgrounds,
      fallback?.backgrounds,
      backgroundScore
    );
    const resolvedMusic = pickRicherList(primary?.music, fallback?.music, musicScore);

    const primaryTheme =
      primary?.theme && Object.keys(primary.theme).length > 0 ? primary.theme : undefined;
    const fallbackTheme =
      fallback?.theme && Object.keys(fallback.theme).length > 0 ? fallback.theme : undefined;

    return {
      version: primary?.version ?? fallback?.version ?? 1,
      updatedAt:
        [primary?.updatedAt, fallback?.updatedAt]
          .filter((value): value is string => Boolean(value))
          .sort()
          .at(-1) ?? new Date().toISOString(),
      ...(resolvedBackgrounds ? { backgrounds: resolvedBackgrounds } : {}),
      ...(resolvedMusic ? { music: resolvedMusic } : {}),
      ...(primaryTheme || fallbackTheme ? { theme: primaryTheme ?? fallbackTheme } : {}),
    };
  }, [agentId, homePersonalization, myraPersonalization]);
  const activeDailyGlintSessionEntry = React.useMemo(() => {
    if (agentId !== ROOT_AGENT_ID) {
      return null;
    }
    return (
      Object.entries(activeSessions).find(
        ([, session]) => session.agentId === 'myra-personalization'
      ) ?? null
    );
  }, [activeSessions, agentId]);
  const hasActiveDailyGlintRun = React.useMemo(() => {
    return activeDailyGlintSessionEntry !== null;
  }, [activeDailyGlintSessionEntry]);
  const draftSessionPromiseRef = React.useRef<Promise<string | null> | null>(null);
  const suggestionBatchCounterRef = React.useRef(0);
  const appendingSuggestionBatchRef = React.useRef(false);
  const sampledLibraryPhotosRef = React.useRef<Awaited<ReturnType<typeof sampleLibraryPhotos>>>([]);
  const lastPersonalizationUpdateRef = React.useRef<string | null>(null);
  const handleExamplePhraseClickRef = React.useRef<
    | ((selection: {
        message: string;
        photo?: SampledLibraryPhoto;
        enableAutopilot?: boolean;
      }) => void)
    | null
  >(null);
  const refreshRandomSuggestionsRef = React.useRef<(() => Promise<void>) | null>(null);
  const appendSuggestionBatchRef = React.useRef<(() => Promise<void>) | null>(null);

  React.useEffect(() => {
    sampledLibraryPhotosRef.current = sampledLibraryPhotos;
  }, [sampledLibraryPhotos]);

  const theme = React.useMemo<HomePersonalizationTheme | undefined>(() => undefined, []);
  const themeSurfaceClassName = React.useMemo(() => {
    switch (theme?.accentPreset) {
      case 'ocean-mint':
        return "before:absolute before:inset-0 before:bg-[radial-gradient(circle_at_top_right,rgba(45,212,191,0.18),transparent_34%),radial-gradient(circle_at_bottom_left,rgba(56,189,248,0.16),transparent_28%)] before:content-['']";
      case 'sunrise':
        return "before:absolute before:inset-0 before:bg-[radial-gradient(circle_at_top_right,rgba(251,146,60,0.18),transparent_34%),radial-gradient(circle_at_bottom_left,rgba(244,114,182,0.14),transparent_28%)] before:content-['']";
      case 'blue-sky':
      default:
        return "before:absolute before:inset-0 before:bg-[radial-gradient(circle_at_top_right,rgba(59,130,246,0.18),transparent_34%),radial-gradient(circle_at_bottom_left,rgba(56,189,248,0.14),transparent_28%)] before:content-['']";
    }
  }, [theme?.accentPreset]);
  const useScriptTitle = theme?.titleFontFamily ? false : theme?.titleFont === 'script';
  const bodyFontStyle = React.useMemo<React.CSSProperties | undefined>(() => {
    if (theme?.bodyFontFamily) {
      return { fontFamily: theme.bodyFontFamily };
    }
    if (theme?.bodyFont === 'sans') {
      return { fontFamily: '"Sora", "Segoe UI", sans-serif' };
    }
    if (theme?.bodyFont === 'script') {
      return { fontFamily: '"Parisienne", "Brush Script MT", cursive' };
    }
    return undefined;
  }, [theme?.bodyFont, theme?.bodyFontFamily]);
  const titleStyle = React.useMemo<React.CSSProperties | undefined>(() => {
    return {
      ...(theme?.titleFontFamily ? { fontFamily: theme.titleFontFamily } : {}),
      color: '#ffffff',
      textShadow: '0 10px 30px rgba(2, 6, 23, 0.78)',
    };
  }, [theme?.titleFontFamily]);
  const descriptionStyle = React.useMemo<React.CSSProperties | undefined>(() => {
    return {
      ...(theme?.bodyFontFamily ? { fontFamily: theme.bodyFontFamily } : {}),
      color: 'rgba(241, 245, 249, 0.92)',
      textShadow: '0 8px 24px rgba(2, 6, 23, 0.72)',
    };
  }, [theme?.bodyFontFamily]);
  const pageSurfaceStyle = React.useMemo<React.CSSProperties | undefined>(() => {
    if (!theme) {
      return bodyFontStyle;
    }
    const accentGradient =
      Array.isArray(theme.accentGradient) && theme.accentGradient.length >= 2
        ? `linear-gradient(140deg, ${theme.accentGradient.join(', ')})`
        : undefined;
    const themeLayers = [
      accentGradient,
      'radial-gradient(circle at top right, rgba(255,255,255,0.08), transparent 30%)',
      'radial-gradient(circle at bottom left, rgba(15,23,42,0.16), transparent 36%)',
    ].filter(Boolean);
    return {
      ...bodyFontStyle,
      ...(theme.surfaceTint ? { backgroundColor: theme.surfaceTint } : {}),
      ...(themeLayers.length > 0 ? { backgroundImage: themeLayers.join(', ') } : {}),
      backgroundAttachment: 'fixed',
    };
  }, [bodyFontStyle, theme]);

  const attachmentSessionId = draftSessionId ?? PENDING_NEW_CHAT_SESSION_KEY;
  const pendingAttachment = useAttachmentStore(
    state => state.attachments[attachmentSessionId] ?? null
  );
  const liveStreamMap = useLiveStreamStore(state =>
    draftSessionId ? (state.streams[draftSessionId] ?? null) : null
  );
  const liveStreams = React.useMemo<LiveStream[]>(
    () => (liveStreamMap ? Object.values(liveStreamMap) : []),
    [liveStreamMap]
  );
  const activeLiveStream = React.useMemo(
    () => liveStreams.find(stream => stream.streamId === activeLiveStreamId) ?? null,
    [activeLiveStreamId, liveStreams]
  );
  const canUseWindowedOverlay = React.useMemo(() => {
    if (typeof window === 'undefined') {
      return false;
    }
    return Boolean((window as any).electronAPI?.avatarMode?.enable);
  }, []);
  const workspaceTaskIconUrl = React.useMemo(
    () => resolveWorkspaceTaskIconUrl(selectedWorkspace),
    [selectedWorkspace]
  );
  const handleToggleTaskDailyAtSix = React.useCallback(
    async (task: UITask, enabled: boolean) => {
      try {
        if (enabled) {
          await updateTaskMutation.mutateAsync({
            taskId: task.id,
            updates: {
              status: 'active',
              trigger: buildDailySixAmTrigger(task),
              nextRunAt: null,
            },
          });
          showSuccess(`Scheduled ${task.name} for daily 6AM runs.`);
          return;
        }

        await updateTaskMutation.mutateAsync({
          taskId: task.id,
          updates: {
            status: 'paused',
            nextRunAt: null,
          },
        });
        showSuccess(`Paused the daily schedule for ${task.name}.`);
      } catch (error) {
        console.error('[NewChatPage] Failed to update task cadence:', error);
        showError(`Failed to update ${task.name}`);
      }
    },
    [showError, showSuccess, updateTaskMutation]
  );
  const handleToggleTaskRunOnNextAvailability = React.useCallback(
    async (task: UITask, enabled: boolean) => {
      const timeTrigger = getTimeTrigger(task);
      if (!timeTrigger) {
        return;
      }
      try {
        await updateTaskMutation.mutateAsync({
          taskId: task.id,
          updates: {
            trigger: [
              {
                ...timeTrigger,
                runOnNextAvailability: enabled,
              },
            ],
            nextRunAt: null,
          },
        });
        showSuccess(
          enabled
            ? `${task.name} will catch up when this laptop is available.`
            : `${task.name} will wait for its next scheduled run.`
        );
      } catch (error) {
        console.error('[NewChatPage] Failed to update task availability fallback:', error);
        showError(`Failed to update ${task.name}`);
      }
    },
    [showError, showSuccess, updateTaskMutation]
  );
  const taskRailItems = React.useMemo(
    () =>
      homeTasks
        .map(task => {
          const preview = extractTaskPreviewMetadata(task as Record<string, unknown>);
          const taskName = preview.title || task.name?.trim() || 'Untitled Task';
          const taskSubtitle = preview.subtitle || task.description?.trim() || undefined;
          const suggestionTitle = toTaskSuggestionPrompt(taskName);
          const title = useWorkspaceTaskRailOnly ? taskName : suggestionTitle || '';
          const previewImageUrl = preview.imageUrl
            ? (resolveSessionAssetSrc([preview.imageUrl]) ??
              (preview.imageUrl.startsWith('/') ? `file://${preview.imageUrl}` : preview.imageUrl))
            : undefined;
          const timeTrigger = getTimeTrigger(task);
          const hasTimeTrigger = Boolean(timeTrigger);
          const dailyAtSixEnabled = task.status === 'active' && isDailySixAmTrigger(task);
          return {
            id: `task-${task.id}`,
            title,
            description: taskSubtitle,
            imageUrl: previewImageUrl,
            thumbUrl: workspaceTaskIconUrl,
            icon: ListTodo,
            centerContent: false,
            compact: true,
            isPersonalized: (task as Record<string, unknown>).source === 'personalization',
            disabled: runTaskMutation.isPending || updateTaskMutation.isPending,
            taskControls: {
              dailyAtSixEnabled,
              hasTimeTrigger,
              runOnNextAvailabilityEnabled: timeTrigger?.runOnNextAvailability === true,
              disableControls: updateTaskMutation.isPending,
              onToggleDailyAtSix: (nextValue: boolean) => {
                void handleToggleTaskDailyAtSix(task, nextValue);
              },
              onToggleRunOnNextAvailability: (nextValue: boolean) => {
                void handleToggleTaskRunOnNextAvailability(
                  dailyAtSixEnabled
                    ? task
                    : {
                        ...task,
                        trigger: buildDailySixAmTrigger(task),
                      },
                  nextValue
                );
              },
            },
            onClick: async () => {
              try {
                await runTaskMutation.mutateAsync({ taskId: task.id, triggerSource: 'manual' });
                showSuccess(`Launched ${taskName}`);
              } catch (error) {
                console.error('[NewChatPage] Failed to launch task:', error);
                showError(`Failed to launch ${taskName}`);
              }
            },
          };
        })
        .filter(item => {
          if (!item.title) {
            return false;
          }
          if (useWorkspaceTaskRailOnly) {
            return true;
          }
          return !isVagueSuggestionTaskTitle(item.title);
        }),
    [
      homeTasks,
      handleToggleTaskDailyAtSix,
      handleToggleTaskRunOnNextAvailability,
      runTaskMutation,
      showError,
      showSuccess,
      updateTaskMutation.isPending,
      useWorkspaceTaskRailOnly,
      workspaceTaskIconUrl,
    ]
  );
  const displayedRailItems = React.useMemo(
    () => (useWorkspaceTaskRailOnly ? taskRailItems : suggestionRailItems),
    [suggestionRailItems, taskRailItems, useWorkspaceTaskRailOnly]
  );
  const nextSuggestionBatchKey = React.useCallback(
    (prefix: string) =>
      `${prefix}-${Date.now().toString(36)}-${suggestionBatchCounterRef.current++}`,
    []
  );
  const buildSuggestionBatch = React.useCallback(
    (photos: readonly SampledLibraryPhoto[], batchKey: string) =>
      buildSuggestionFeedBatch(
        {
          batchKey,
          personalization: combinedPersonalization,
          photos: [...photos],
          taskItems: taskRailItems,
        },
        selection => {
          handleExamplePhraseClickRef.current?.(selection);
        }
      ),
    [combinedPersonalization, taskRailItems]
  );
  const refreshRandomSuggestions = React.useCallback(async () => {
    if (useWorkspaceTaskRailOnly) {
      setSuggestionRailItems([]);
      return;
    }
    setRefreshingSuggestedTasks(true);
    try {
      const photoBatches = await Promise.all(
        Array.from({ length: INITIAL_SUGGESTION_BATCH_COUNT }, () =>
          sampleLibraryPhotos(SUGGESTION_BATCH_PHOTO_COUNT)
        )
      );
      const mergedPhotos = mergeSampledPhotoLists(...photoBatches);
      setSampledLibraryPhotos(mergedPhotos);
      const nextItems = photoBatches.flatMap((batch, index) =>
        buildSuggestionBatch(
          batch.length > 0 ? batch : mergedPhotos,
          nextSuggestionBatchKey(`refresh-${index}`)
        )
      );
      setSuggestionRailItems(nextItems.slice(0, MAX_SUGGESTION_FEED_ITEMS));
    } catch (error) {
      console.error('[NewChatPage] Failed to sample library photos:', error);
      showError(error instanceof Error ? error.message : 'Failed to load random photo tasks.');
    } finally {
      setRefreshingSuggestedTasks(false);
    }
  }, [buildSuggestionBatch, nextSuggestionBatchKey, showError, useWorkspaceTaskRailOnly]);

  const appendSuggestionBatch = React.useCallback(async () => {
    if (useWorkspaceTaskRailOnly) {
      return;
    }
    if (appendingSuggestionBatchRef.current) {
      return;
    }
    appendingSuggestionBatchRef.current = true;
    try {
      const freshPhotos = await sampleLibraryPhotos(SUGGESTION_BATCH_PHOTO_COUNT);
      const combinedPhotos = mergeSampledPhotoLists(sampledLibraryPhotosRef.current, freshPhotos);
      setSampledLibraryPhotos(combinedPhotos);
      const batch = buildSuggestionBatch(
        freshPhotos.length > 0 ? freshPhotos : combinedPhotos,
        nextSuggestionBatchKey('append')
      );
      setSuggestionRailItems(previous => {
        const combined = [...previous, ...batch];
        return combined.length > MAX_SUGGESTION_FEED_ITEMS
          ? combined.slice(combined.length - MAX_SUGGESTION_FEED_ITEMS)
          : combined;
      });
    } catch (error) {
      console.error('[NewChatPage] Failed to append suggestion batch:', error);
    } finally {
      appendingSuggestionBatchRef.current = false;
    }
  }, [buildSuggestionBatch, nextSuggestionBatchKey, useWorkspaceTaskRailOnly]);

  React.useEffect(() => {
    refreshRandomSuggestionsRef.current = refreshRandomSuggestions;
  }, [refreshRandomSuggestions]);

  React.useEffect(() => {
    appendSuggestionBatchRef.current = appendSuggestionBatch;
  }, [appendSuggestionBatch]);

  const handlePersonalizeSuggestions = React.useCallback(async () => {
    if (refreshingSuggestedTasks || hasActiveDailyGlintRun) {
      return;
    }
    setPersonalizeDialogOpen(false);
    setRefreshingSuggestedTasks(true);
    try {
      await runPersonalizationRefresh({
        agentId,
      });
      showSuccess('Personalization refresh started.');
    } catch (error) {
      console.error('[NewChatPage] Failed to start personalized suggestion refresh:', error);
      showError(
        error instanceof Error ? error.message : 'Failed to start personalization refresh.'
      );
    } finally {
      setRefreshingSuggestedTasks(false);
    }
  }, [agentId, hasActiveDailyGlintRun, refreshingSuggestedTasks, showError, showSuccess]);
  const handleTogglePersonalizedGlintDaily = React.useCallback(
    async (enabled: boolean) => {
      try {
        let taskId = personalizationRefreshTask?.id ?? null;
        let taskForUpdate = personalizationRefreshTask;

        if (!taskId) {
          taskId = await ensurePersonalizationRefreshTask({ agentId: ROOT_AGENT_ID });
          taskForUpdate = tasks.find(task => task.id === taskId) ?? null;
        }

        await updateTaskMutation.mutateAsync({
          taskId,
          updates: enabled
            ? {
                status: 'active',
                trigger: taskForUpdate
                  ? buildDailySixAmTrigger(taskForUpdate)
                  : [
                      {
                        type: 'time' as const,
                        frequency: 'daily' as const,
                        startDate: getLocalIsoDate(),
                        timeOfDay: '06:00',
                        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
                      },
                    ],
                nextRunAt: null,
              }
            : {
                status: 'paused',
                trigger: taskForUpdate ? removeTimeTriggers(taskForUpdate) : [],
                nextRunAt: null,
              },
        });

        showSuccess(
          enabled
            ? 'Personalized Glint will run daily at 6AM.'
            : 'Personalized Glint daily schedule paused.'
        );
      } catch (error) {
        console.error('[NewChatPage] Failed to update Personalized Glint schedule:', error);
        showError('Failed to update Personalized Glint schedule.');
      }
    },
    [personalizationRefreshTask, showError, showSuccess, tasks, updateTaskMutation]
  );

  React.useEffect(() => {
    if (selectedWorkspace.kind !== 'default') {
      return;
    }
    void ensurePersonalizationRefreshTask({ agentId: ROOT_AGENT_ID }).catch(error => {
      console.error('[NewChatPage] Failed to ensure personalization refresh task:', error);
    });
  }, [selectedWorkspace.kind]);

  const createSession = React.useCallback(async (): Promise<string> => {
    const result = await chatAPI.initSession({
      agentId,
      aglitReferenceId:
        forcedReferenceId ||
        (selectedWorkspace.kind === 'reference' ? selectedWorkspace.referenceId : undefined),
      userInitiated: true,
    });
    if (!result.success || !result.sessionId?.trim()) {
      throw new Error(result.error || 'Failed to initialize chat session');
    }
    return result.sessionId.trim();
  }, [agentId, forcedReferenceId, selectedWorkspace]);

  const enableSessionAutopilot = React.useCallback(
    async (sessionId: string): Promise<void> => {
      const result = await p1_chatTools.chat(
        {
          action: 'set_agent_mode',
          sessionId,
          agentId,
          autoApproveTools: true,
        },
        'UI: Enable autopilot for suggested new-chat task',
        {
          agentId: ROOT_AGENT_ID,
          sessionId,
          source: 'user',
          userInitiated: true,
        }
      );
      if (!result.success) {
        throw new Error(result.error || 'Failed to enable autopilot for the chat session.');
      }
    },
    [agentId]
  );

  const buildAttachmentPayloadFromPending = React.useCallback(
    async (attachment: PendingAttachmentState): Promise<AttachmentPayload> => {
      const base64 = await useAttachmentStore.getState().readAttachmentAsBase64(attachment.file);
      return {
        ...attachment,
        name: attachment.name || attachment.file.name || 'attachment',
        mimeType: attachment.mimeType || attachment.file.type || 'application/octet-stream',
        size: attachment.size ?? attachment.file.size,
        base64,
        localUri: attachment.previewUrl ?? undefined,
      };
    },
    []
  );

  const buildSampledPhotoAttachment = React.useCallback(
    async (
      photo: SampledLibraryPhoto
    ): Promise<{ pending: PendingAttachmentState; payload: AttachmentPayload }> => {
      const fallbackMimeType = inferImageMimeType(photo.filePath);
      const fileName = fileNameFromPath(photo.filePath);
      const file = photo.assetUrl.startsWith('data:')
        ? decodeDataUrlToFile(photo.assetUrl, fileName, fallbackMimeType)
        : await (async () => {
            const response = await fetch(photo.assetUrl);
            if (!response.ok) {
              throw new Error(`Failed to load sampled photo (${response.status})`);
            }
            const blob = await response.blob();
            const mimeType = blob.type || fallbackMimeType;
            return new File([blob], fileName, { type: mimeType });
          })();
      const mimeType = file.type || fallbackMimeType;
      const pending: PendingAttachmentState = {
        file,
        previewUrl: URL.createObjectURL(file),
        name: file.name,
        mimeType,
        size: file.size,
      };
      return {
        pending,
        payload: await buildAttachmentPayloadFromPending(pending),
      };
    },
    [buildAttachmentPayloadFromPending]
  );

  const ensureDraftSession = React.useCallback(async (): Promise<string | null> => {
    if (draftSessionId) {
      return draftSessionId;
    }
    if (draftSessionPromiseRef.current) {
      return draftSessionPromiseRef.current;
    }

    const promise = (async () => {
      setInitializingSession(true);
      try {
        const nextSessionId = await createSession();
        const attachmentStore = useAttachmentStore.getState();
        const pendingAttachmentState = attachmentStore.getPendingAttachment(
          PENDING_NEW_CHAT_SESSION_KEY
        );
        if (pendingAttachmentState) {
          attachmentStore.setPendingAttachment(nextSessionId, pendingAttachmentState);
          attachmentStore.clearPendingAttachment(PENDING_NEW_CHAT_SESSION_KEY);
        }
        setDraftSessionId(nextSessionId);
        return nextSessionId;
      } catch (error) {
        console.error('[NewChatPage] Failed to create draft session:', error);
        showError('Failed to start a new chat session.');
        return null;
      } finally {
        setInitializingSession(false);
        draftSessionPromiseRef.current = null;
      }
    })();

    draftSessionPromiseRef.current = promise;
    return promise;
  }, [createSession, draftSessionId, showError]);

  const refreshQueuedMessages = React.useCallback(
    async (sessionIdOverride?: string | null) => {
      const activeSessionId = sessionIdOverride ?? draftSessionId;
      if (!activeSessionId) {
        setQueuedMessages([]);
        return;
      }

      try {
        const result = await p1_todoTools.todo({ action: 'view' }, 'UI: Load session todos', {
          agentId,
          sessionId: activeSessionId,
          source: 'user',
          userInitiated: true,
        });
        if (!result.success || !result.data) {
          setQueuedMessages([]);
          return;
        }
        const rawTodos =
          (result.data as { todos?: unknown[]; items?: unknown[] }).todos ??
          (result.data as { todos?: unknown[]; items?: unknown[] }).items ??
          [];
        const todos = normalizeTodos(Array.isArray(rawTodos) ? rawTodos : []);
        setQueuedMessages(todos);
      } catch (error) {
        console.error('[NewChatPage] Failed to refresh todos:', error);
      }
    },
    [agentId, draftSessionId]
  );

  React.useEffect(() => {
    setDraft('');
    setDraftSessionId(null);
    setQueuedMessages([]);
    draftSessionPromiseRef.current = null;
  }, [selectedWorkspace.id]);

  React.useEffect(() => {
    void ensureDraftSession();
  }, [ensureDraftSession]);

  React.useEffect(() => {
    if (!draftSessionId) {
      return;
    }
    void refreshQueuedMessages(draftSessionId);
  }, [draftSessionId, refreshQueuedMessages]);

  React.useEffect(() => {
    if (useWorkspaceTaskRailOnly) {
      setSuggestionRailItems([]);
      return;
    }
    void refreshRandomSuggestionsRef.current?.();
  }, [selectedWorkspace.id, useWorkspaceTaskRailOnly]);

  React.useEffect(() => {
    if (useWorkspaceTaskRailOnly) {
      return;
    }
    const intervalId = window.setInterval(() => {
      void appendSuggestionBatchRef.current?.();
    }, 18000);
    return () => {
      window.clearInterval(intervalId);
    };
  }, [selectedWorkspace.id, useWorkspaceTaskRailOnly]);

  React.useEffect(() => {
    if (useWorkspaceTaskRailOnly) {
      return;
    }
    const updatedAt = combinedPersonalization?.updatedAt ?? null;
    if (!updatedAt || updatedAt === lastPersonalizationUpdateRef.current) {
      return;
    }
    lastPersonalizationUpdateRef.current = updatedAt;
    if (sampledLibraryPhotosRef.current.length === 0) {
      return;
    }
    const batch = buildSuggestionBatch(
      sampledLibraryPhotosRef.current,
      nextSuggestionBatchKey('personalized')
    );
    setSuggestionRailItems(previous => {
      const combined = [...previous, ...batch];
      return combined.length > MAX_SUGGESTION_FEED_ITEMS
        ? combined.slice(combined.length - MAX_SUGGESTION_FEED_ITEMS)
        : combined;
    });
  }, [
    buildSuggestionBatch,
    combinedPersonalization?.updatedAt,
    nextSuggestionBatchKey,
    useWorkspaceTaskRailOnly,
  ]);

  const openOverlay = React.useCallback(
    async (
      mode: 'text' | 'voice',
      sessionId: string,
      options?: { message?: string }
    ): Promise<boolean> => {
      const trimmedMessage = typeof options?.message === 'string' ? options.message.trim() : '';
      const electronAPI = (
        window as {
          electronAPI?: {
            avatarMode?: {
              enable: (
                agentId: string,
                sessionId: string | null,
                mode: 'text' | 'voice',
                options?: {
                  agentName?: string;
                  skipIntroPhrase?: boolean;
                  summonMessage?: string;
                }
              ) => Promise<{ success: boolean; error?: string }>;
            };
          };
        }
      ).electronAPI;

      if (!electronAPI?.avatarMode?.enable) {
        setChatDialogMode(mode);
        setChatDialogInitialMessage(trimmedMessage);
        setChatDialogAutoLaunch(mode === 'text' && trimmedMessage.length > 0);
        setChatDialogKey(prev => prev + 1);
        setShowChatDialog(true);
        return true;
      }

      const result = await electronAPI.avatarMode.enable(agentId, sessionId, mode, {
        agentName: agentDisplayName,
        skipIntroPhrase: mode === 'text' && trimmedMessage.length > 0,
        summonMessage: mode === 'text' && trimmedMessage.length > 0 ? trimmedMessage : undefined,
      });

      if (!result?.success) {
        console.warn('[NewChatPage] Failed to open overlay:', result?.error);
        showError(`Failed to open ${mode === 'voice' ? 'voice' : 'chat'} session.`);
        return false;
      }

      return true;
    },
    [agentDisplayName, agentId]
  );

  const handleExamplePhraseClick = React.useCallback(
    async (selection: {
      message: string;
      photo?: SampledLibraryPhoto;
      enableAutopilot?: boolean;
    }) => {
      try {
        const trimmedPhrase = selection.message.trim();
        if (!trimmedPhrase) {
          return;
        }

        const preparedPhotoAttachment = selection.photo
          ? await buildSampledPhotoAttachment(selection.photo)
          : null;

        if (!canUseWindowedOverlay && forcedReferenceId) {
          setLaunchingText(true);
          try {
            const initResult = await chatAPI.initSession({
              agentId,
              aglitReferenceId: forcedReferenceId,
              userInitiated: true,
              focus: false,
            });
            const resolvedSessionId =
              getChatLaunchSessionId(initResult) ?? (await resolveLatestChatSessionId(agentId));
            if (!resolvedSessionId) {
              throw new Error(getChatLaunchError(initResult, 'Failed to initialize chat'));
            }
            if (selection.enableAutopilot === true) {
              await enableSessionAutopilot(resolvedSessionId);
            }
            setDraft('');
            setQueuedMessages([]);
            setDraftSessionId(null);
            setCurrentView('chat');
            navigateToRemoteScopedChatSession(resolvedSessionId, { mode: 'text' });
            const sendResult = await chatAPI.sendMessage(
              trimmedPhrase,
              agentId,
              resolvedSessionId,
              {
                attachments: preparedPhotoAttachment
                  ? [preparedPhotoAttachment.payload]
                  : undefined,
              }
            );
            if (!sendResult?.success) {
              throw new Error(sendResult?.error || 'Failed to send message');
            }
            void loadRecentConversations();
            if (typeof window !== 'undefined') {
              window.setTimeout(() => {
                void loadRecentConversations();
              }, 1500);
            }
            void ensureDraftSession();
          } catch (error) {
            console.error('[NewChatPage] Failed to launch scoped remote phrase:', error);
            showError('Failed to start a new chat session.');
          } finally {
            setLaunchingText(false);
          }
          return;
        }

        if (!canUseWindowedOverlay) {
          setChatDialogMode('text');
          setChatDialogInitialMessage(trimmedPhrase);
          setChatDialogInitialAttachments(
            preparedPhotoAttachment ? [preparedPhotoAttachment.payload] : null
          );
          setChatDialogInitialAutopilotEnabled(selection.enableAutopilot === true);
          setChatDialogAutoLaunch(true);
          setChatDialogKey(prev => prev + 1);
          setShowChatDialog(true);
          return;
        }

        const sessionId = await ensureDraftSession();
        if (!sessionId) {
          return;
        }

        setLaunchingText(true);
        try {
          if (preparedPhotoAttachment) {
            useAttachmentStore
              .getState()
              .setPendingAttachment(sessionId, preparedPhotoAttachment.pending);
          }
          if (selection.enableAutopilot === true) {
            await enableSessionAutopilot(sessionId);
          }
          const opened = await openOverlay('text', sessionId, { message: trimmedPhrase });
          if (!opened) {
            return;
          }
          setDraft('');
          setQueuedMessages([]);
          setDraftSessionId(null);
          void ensureDraftSession();
        } finally {
          setLaunchingText(false);
        }
        return;
      } catch (error) {
        console.error('[NewChatPage] Failed to prepare example phrase attachment:', error);
        showError('Failed to prepare the photo attachment.');
      }
    },
    [
      agentId,
      buildSampledPhotoAttachment,
      canUseWindowedOverlay,
      ensureDraftSession,
      enableSessionAutopilot,
      forcedReferenceId,
      loadRecentConversations,
      openOverlay,
      setCurrentView,
      showError,
    ]
  );

  React.useEffect(() => {
    handleExamplePhraseClickRef.current = selection => {
      void handleExamplePhraseClick(selection);
    };
  }, [handleExamplePhraseClick]);
  const handleSubmit = React.useCallback(async () => {
    const hasLaunchContent =
      draft.trim().length > 0 || Boolean(pendingAttachment) || queuedMessages.length > 0;
    if (!hasLaunchContent) {
      return;
    }

    if (!canUseWindowedOverlay && forcedReferenceId) {
      setLaunchingText(true);
      try {
        const trimmedDraft = draft.trim();
        const initialAttachments =
          pendingAttachment && trimmedDraft.length > 0
            ? [await buildAttachmentPayloadFromPending(pendingAttachment)]
            : undefined;
        const response = await chatAPI.initSession({
          agentId,
          aglitReferenceId: forcedReferenceId,
          userInitiated: true,
          focus: false,
        });
        const resolvedSessionId =
          getChatLaunchSessionId(response) ?? (await resolveLatestChatSessionId(agentId));
        if (!resolvedSessionId) {
          throw new Error(getChatLaunchError(response, 'Failed to initialize chat'));
        }
        setDraft('');
        setQueuedMessages([]);
        setDraftSessionId(null);
        setCurrentView('chat');
        navigateToRemoteScopedChatSession(resolvedSessionId, { mode: 'text' });
        if (trimmedDraft.length > 0) {
          const sendResult = await chatAPI.sendMessage(trimmedDraft, agentId, resolvedSessionId, {
            attachments: initialAttachments,
          });
          if (!sendResult?.success) {
            throw new Error(sendResult?.error || 'Failed to send message');
          }
        }
        void loadRecentConversations();
        if (typeof window !== 'undefined') {
          window.setTimeout(() => {
            void loadRecentConversations();
          }, 1500);
        }
        void ensureDraftSession();
      } catch (error) {
        console.error('[NewChatPage] Failed to launch scoped remote chat:', error);
        showError('Failed to start a new chat session.');
      } finally {
        setLaunchingText(false);
      }
      return;
    }

    if (!canUseWindowedOverlay) {
      const initialAttachments =
        pendingAttachment && draft.trim().length > 0
          ? [await buildAttachmentPayloadFromPending(pendingAttachment)]
          : null;
      setChatDialogMode('text');
      setChatDialogInitialMessage(draft);
      setChatDialogInitialAttachments(initialAttachments);
      setChatDialogInitialAutopilotEnabled(false);
      setChatDialogAutoLaunch(draft.trim().length > 0);
      setChatDialogKey(prev => prev + 1);
      setShowChatDialog(true);
      return;
    }

    const sessionId = await ensureDraftSession();
    if (!sessionId) {
      return;
    }

    setLaunchingText(true);
    try {
      const opened = await openOverlay('text', sessionId, { message: draft });
      if (!opened) {
        return;
      }
      setDraft('');
      setQueuedMessages([]);
      setDraftSessionId(null);
      void ensureDraftSession();
    } finally {
      setLaunchingText(false);
    }
  }, [
    canUseWindowedOverlay,
    draft,
    buildAttachmentPayloadFromPending,
    ensureDraftSession,
    forcedReferenceId,
    agentId,
    loadRecentConversations,
    openOverlay,
    pendingAttachment,
    queuedMessages.length,
    setCurrentView,
    showError,
  ]);

  const handleStartVoice = React.useCallback(async () => {
    if (!canUseWindowedOverlay && forcedReferenceId) {
      setLaunchingVoice(true);
      try {
        const voiceSessionId = await createSession();
        setCurrentView('chat');
        navigateToRemoteScopedChatSession(voiceSessionId, { mode: 'voice' });
        void loadRecentConversations();
      } catch (error) {
        console.error('[NewChatPage] Failed to launch scoped remote voice session:', error);
        showError('Failed to start a new voice session.');
      } finally {
        setLaunchingVoice(false);
      }
      return;
    }

    if (!canUseWindowedOverlay) {
      setChatDialogMode('voice');
      setChatDialogInitialMessage('');
      setChatDialogInitialAttachments(null);
      setChatDialogInitialAutopilotEnabled(false);
      setChatDialogAutoLaunch(false);
      setChatDialogKey(prev => prev + 1);
      setShowChatDialog(true);
      return;
    }

    setLaunchingVoice(true);
    try {
      const voiceSessionId = await createSession();
      if (!voiceSessionId) {
        return;
      }
      await openOverlay('voice', voiceSessionId);
    } catch (error) {
      console.error('[NewChatPage] Failed to launch voice session:', error);
      showError('Failed to start a new voice session.');
    } finally {
      setLaunchingVoice(false);
    }
  }, [
    canUseWindowedOverlay,
    createSession,
    forcedReferenceId,
    loadRecentConversations,
    openOverlay,
    setCurrentView,
    showError,
  ]);

  const handleOpenSketch = React.useCallback(async () => {
    const sessionId = await ensureDraftSession();
    if (!sessionId) {
      return;
    }

    const canvasId = createSketchCanvasId();
    const streamId = canvasId;
    const now = Date.now();
    const displayCanvasSuffix = canvasId.slice(-8);

    useLiveStreamStore.getState().updateStream(sessionId, {
      streamId,
      appId: SKETCH_APP_ID,
      appName: SKETCH_APP_NAME,
      windowId: streamId,
      windowName: `${SKETCH_WINDOW_NAME} (${displayCanvasSuffix})`,
      sessionId,
      agentId: 'local',
      timestamp: now,
      createdAt: now,
      updatedAt: now,
      status: 'running',
      frames: [],
      annotations: [],
    });

    setActiveLiveStreamId(streamId);
  }, [ensureDraftSession]);

  const handleAddTodo = React.useCallback(
    async (content: string) => {
      const sessionId = await ensureDraftSession();
      if (!sessionId) {
        return;
      }
      const trimmedContent = content.trim();
      if (!trimmedContent) {
        return;
      }
      try {
        const result = await p1_todoTools.todo(
          {
            action: 'add',
            items: [trimmedContent],
          },
          'User added todo item',
          {
            agentId,
            sessionId,
            source: 'user',
            hiddenFromConversation: true,
            userInitiated: true,
          }
        );
        if (!result.success) {
          throw new Error(result.error || 'Failed to add todo');
        }
        await refreshQueuedMessages(sessionId);
      } catch (error) {
        console.error('[NewChatPage] Failed to add todo:', error);
        showError('Failed to add todo.');
      }
    },
    [agentId, ensureDraftSession, refreshQueuedMessages, showError]
  );

  const handleCancelTodo = React.useCallback(
    async (todoId: string) => {
      const sessionId = draftSessionId;
      if (!sessionId) {
        return;
      }
      try {
        const result = await p1_todoTools.todo(
          {
            action: 'mark_done',
            todoId,
            cancelledType: 'other',
            cancelledReason: 'Cancelled by user',
          },
          'User cancelled todo item',
          {
            agentId,
            sessionId,
            source: 'user',
            hiddenFromConversation: true,
            userInitiated: true,
          }
        );
        if (!result.success) {
          throw new Error(result.error || 'Failed to cancel todo');
        }
        await refreshQueuedMessages(sessionId);
      } catch (error) {
        console.error('[NewChatPage] Failed to cancel todo:', error);
        showError('Failed to cancel task.');
      }
    },
    [agentId, draftSessionId, refreshQueuedMessages, showError]
  );

  const handleMarkTodoDone = React.useCallback(
    async (todoId: string) => {
      const sessionId = draftSessionId;
      if (!sessionId) {
        return;
      }
      try {
        const result = await p1_todoTools.todo(
          {
            action: 'mark_done',
            todoId,
            userCompleted: true,
          },
          'User marked todo as done',
          {
            agentId,
            sessionId,
            source: 'user',
            hiddenFromConversation: true,
            userInitiated: true,
          }
        );
        if (!result.success) {
          throw new Error(result.error || 'Failed to mark todo done');
        }
        await refreshQueuedMessages(sessionId);
      } catch (error) {
        console.error('[NewChatPage] Failed to mark todo done:', error);
        showError('Failed to mark todo as done.');
      }
    },
    [agentId, draftSessionId, refreshQueuedMessages, showError]
  );

  const canSend =
    draft.trim().length > 0 || Boolean(pendingAttachment) || queuedMessages.length > 0;

  return (
    <div
      className={`app-cosmos-base relative flex h-full min-h-full flex-col overflow-x-hidden overflow-y-auto text-slate-100 ${themeSurfaceClassName}`}
      style={
        {
          WebkitAppRegion: 'no-drag',
          ...pageSurfaceStyle,
        } as React.CSSProperties
      }
    >
      {!useWorkspaceTaskRailOnly ? (
        <HomePersonalizationPanel
          agentId={agentId}
          sessionId={draftSessionId}
          onPersonalizationChange={setHomePersonalization}
          personalization={combinedPersonalization}
        />
      ) : null}
      <div className="app-cosmos-grid pointer-events-none fixed inset-0" />
      <div className="app-cosmos-stars pointer-events-none fixed inset-0" />
      <div className="app-cosmos-planets pointer-events-none fixed inset-0" />
      <div className="relative z-10 mx-auto flex w-full max-w-[760px] flex-1 flex-col px-6 pb-4 pt-3 sm:px-10 sm:pb-6 sm:pt-5 lg:px-12">
        {canShowWorkspaceSelector ? (
          <div className="mb-3 flex items-center justify-end">
            <AglitSelector
              workspaces={workspaces}
              selectedId={selectedWorkspace.id}
              onChange={setSelectedWorkspaceId}
              onRefresh={refreshWorkspaces}
              refreshing={refreshingWorkspaces}
            />
          </div>
        ) : null}

        <div className="my-auto mx-auto w-full max-w-[640px]">
          <AglitPageHeader
            title={chatTitle}
            description={agentDescription}
            workspaces={workspaces}
            selectedWorkspaceId={selectedWorkspace.id}
            onSelectWorkspace={setSelectedWorkspaceId}
            onRefreshWorkspaces={refreshWorkspaces}
            refreshingWorkspaces={refreshingWorkspaces}
            showWorkspaceSelector={false}
            showIcon={false}
            iconSrc="/logo-icon.png"
            whiteIcon={true}
            centerText={true}
            compactText={true}
            useCursiveTitle={useScriptTitle}
            titleStyle={titleStyle}
            descriptionStyle={descriptionStyle}
          />

          <NewChatComposer
            agentDisplayName={agentDisplayName}
            attachmentSessionId={attachmentSessionId}
            draft={draft}
            onDraftChange={setDraft}
            onSubmit={() => {
              void handleSubmit();
            }}
            onStartVoice={() => {
              void handleStartVoice();
            }}
            onOpenSketch={() => {
              void handleOpenSketch();
            }}
            launchingText={launchingText}
            launchingVoice={launchingVoice}
            initializingSession={initializingSession}
            canSend={canSend}
            theme={theme}
          />

          {displayedRailItems.length > 0 ? (
            <section className="mt-3">
              <div className="min-w-0">
                <AglitCardRail
                  items={displayedRailItems}
                  animationSeconds={useWorkspaceTaskRailOnly ? undefined : 220}
                  autoScrollPxPerSecond={useWorkspaceTaskRailOnly ? undefined : 30}
                  autoScrollMode={useWorkspaceTaskRailOnly ? undefined : 'loop'}
                  autoScrollDirection={useWorkspaceTaskRailOnly ? undefined : 'right'}
                  scrollWithVerticalWheel={true}
                  centerTrack={true}
                  onNeedMoreItems={() => {
                    void appendSuggestionBatchRef.current?.();
                  }}
                />
              </div>
              {!useWorkspaceTaskRailOnly ? (
                <div className="flex justify-end py-2">
                  <div className="relative flex items-center gap-2">
                    <div className="absolute bottom-full right-0 mb-2">
                      <AnchoredDialog
                        isOpen={personalizeDialogOpen}
                        onClose={() => setPersonalizeDialogOpen(false)}
                        title="Personalized Glint"
                        description="Generate personalized music, backgrounds, task suggestions, and suggested meals based on your browser history, chat history, and opened apps."
                        headerExtra={
                          <label className="flex items-start gap-3 text-left">
                            <input
                              type="checkbox"
                              checked={personalizedGlintDailyEnabled}
                              onChange={event =>
                                void handleTogglePersonalizedGlintDaily(event.target.checked)
                              }
                              disabled={updateTaskMutation.isPending}
                              className="mt-0.5 h-4 w-4 rounded border-slate-500/80 bg-slate-900/55 text-sky-400 focus:ring-sky-500"
                            />
                            <span className="block text-[12px] font-medium text-slate-100">
                              Run once a day
                            </span>
                          </label>
                        }
                        widthClassName="w-[304px]"
                        compact={true}
                        headerClassName="px-3 py-3"
                        bodyClassName="px-3 pb-0 pt-0"
                        secondaryAction={{
                          label: 'Cancel',
                          onClick: () => setPersonalizeDialogOpen(false),
                        }}
                        primaryAction={{
                          label: refreshingSuggestedTasks
                            ? 'Starting...'
                            : hasActiveDailyGlintRun
                              ? 'Running...'
                              : 'Personalize',
                          onClick: () => void handlePersonalizeSuggestions(),
                          disabled: refreshingSuggestedTasks || hasActiveDailyGlintRun,
                        }}
                      />
                    </div>
                    <button
                      type="button"
                      className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-sky-300/20 bg-slate-950/76 text-sky-100 shadow-[0_10px_28px_-18px_rgba(56,189,248,0.9),inset_0_1px_0_rgba(255,255,255,0.05)] backdrop-blur-xl transition hover:border-sky-200/35 hover:bg-slate-900/82 hover:text-white disabled:cursor-not-allowed disabled:opacity-50"
                      onClick={() => void refreshRandomSuggestions()}
                      disabled={refreshingSuggestedTasks}
                      title="Shuffle suggestions"
                      aria-label="Shuffle suggestions"
                    >
                      {refreshingSuggestedTasks ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <RefreshCw className="h-3.5 w-3.5" />
                      )}
                    </button>
                    <button
                      type="button"
                      className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-sky-300/20 bg-slate-950/76 text-sky-100 shadow-[0_10px_28px_-18px_rgba(56,189,248,0.9),inset_0_1px_0_rgba(255,255,255,0.05)] backdrop-blur-xl transition hover:border-sky-200/35 hover:bg-slate-900/82 hover:text-white disabled:cursor-not-allowed disabled:opacity-50"
                      onClick={() => setPersonalizeDialogOpen(open => !open)}
                      disabled={refreshingSuggestedTasks}
                      title="Personalized Glint"
                      aria-label="Personalized Glint"
                    >
                      <Sparkles className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              ) : null}
            </section>
          ) : null}
        </div>
      </div>

      {activeLiveStream ? (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-slate-950/62 p-4 backdrop-blur-[3px]">
          <div className="h-[min(78vh,720px)] w-[min(92vw,1040px)]">
            <AnchoredDialog
              isOpen={true}
              onClose={() => setActiveLiveStreamId(null)}
              title=""
              widthClassName="w-full"
              hideHeader
              bodyClassName="h-full overflow-hidden p-0"
              className="h-full border-slate-800 bg-[radial-gradient(circle_at_top,rgba(56,189,248,0.08),transparent_36%),linear-gradient(180deg,rgba(2,6,23,0.92),rgba(2,6,23,0.98))] shadow-[0_36px_100px_-40px_rgba(0,0,0,0.92)]"
            >
              <LiveStreamWindow
                event={activeLiveStream}
                attachmentSessionId={draftSessionId ?? undefined}
                variant="full"
                onClose={() => setActiveLiveStreamId(null)}
                className="h-full rounded-none border-0 bg-transparent shadow-none"
              />
            </AnchoredDialog>
          </div>
        </div>
      ) : null}

      <TodoListDialog
        isOpen={todoDialogOpen}
        onClose={() => setTodoDialogOpen(false)}
        todos={queuedMessages}
        toolExecutions={[]}
        liveStreams={[]}
        sessionId={draftSessionId}
        onAddTodo={content => {
          void handleAddTodo(content);
        }}
        onCancelTodo={todoId => {
          void handleCancelTodo(todoId);
        }}
        onMarkTodoDone={todoId => {
          void handleMarkTodoDone(todoId);
        }}
      />
      {showChatDialog && !canUseWindowedOverlay ? (
        <div className="fixed inset-0 z-50 bg-slate-950">
          <ChatDialog
            key={`new-chat-session-${chatDialogKey}`}
            isOpen={showChatDialog}
            onClose={() => setShowChatDialog(false)}
            agentId={agentId}
            mode={chatDialogMode}
            initialMessage={chatDialogInitialMessage}
            initialAttachments={chatDialogInitialAttachments}
            initialAutopilotEnabled={chatDialogInitialAutopilotEnabled}
            autoLaunch={chatDialogAutoLaunch}
            onAutoLaunchComplete={() => setChatDialogAutoLaunch(false)}
            allowSessionActions={true}
            useOverlayChrome={false}
            useCardChrome={false}
            containerClassName="flex h-full min-h-0 bg-slate-950"
            layout="public"
            allowAgentNavigation={false}
            headerVariant="publicChat"
            sessionApiConfig={sessionApiConfig}
            allowAppCapture={false}
          />
        </div>
      ) : null}
    </div>
  );
});

import { AglitCardRail } from '@/components/aglit/AglitCardRail';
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
import { useAglitWorkspace } from '@/hooks/useAglitWorkspace';
import { useHomePersonalization } from '@/hooks/useHomePersonalization';
import { useRunTask, useTasks } from '@/hooks/useTasks';
import { matchesWorkspace, resolveManagedTaskSource } from '@/utils/aglitWorkspace';

import React from 'react';

import type { LiveStream, SessionTodoItem } from '@aglit-ai/types';
import { ListTodo, MessageSquare } from 'lucide-react';

import { chatAPI } from '../api/chat-api';
import { ChatDialog } from '../components/chat/dialog/ChatDialog';
import { HomePersonalizationPanel } from '../components/chat/dialog/HomePersonalizationPanel';
import { NewChatComposer } from '../components/chat/new-chat/NewChatComposer';
import {
  PENDING_NEW_CHAT_SESSION_KEY,
  fallbackExamplePhrases,
  mergeExamplePhrases,
  normalizeExamplePhrases,
  normalizeTodos,
} from '../components/chat/new-chat/newChatUtils';
import { TodoListDialog } from '../components/chat/shared/TodoListDialog';
import { p1_todoTools } from '../generated/tool-client';
import { useToast } from '../hooks/useToast';
import { useAgentStore } from '../stores/agentStore';
import { useAglitAccessStore } from '../stores/aglitAccessStore';
import { useAttachmentStore } from '../stores/attachmentStore';
import { useLiveStreamStore } from '../stores/liveStreamStore';
import { usePageStore } from '../stores/pageStore';
import { useSessionHistoryStore } from '../stores/sessionHistoryStore';
import {
  getChatLaunchError,
  getChatLaunchSessionId,
  resolveLatestChatSessionId,
} from '../utils/chatLaunchResult';
import { navigateToRemoteScopedChatSession } from '../utils/remoteScopedNavigation';

export const NewChatPage = React.memo(function NewChatPage() {
  const { error: showError, success: showSuccess } = useToast();
  const agents = useAgentStore(state => state.agents);
  const setCurrentView = usePageStore(state => state.setCurrentView);
  const loadRecentConversations = useSessionHistoryStore(state => state.loadRecentConversations);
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
  const { data: tasks = [] } = useTasks({ live: true });
  const runTaskMutation = useRunTask();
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
      ? workspaceDisplayName.toLowerCase() === agentDisplayName.toLowerCase()
        ? `Chat with ${agentDisplayName}`
        : `Chat with ${agentDisplayName} (${workspaceDisplayName})`
      : `Chat with ${agentDisplayName}`;
  const configuredExamplePhrases = React.useMemo(() => {
    const scopedWorkspacePhrases = normalizeExamplePhrases(
      selectedWorkspace.kind === 'reference'
        ? selectedWorkspace.primaryAssistantExamplePhrases
        : undefined
    );
    if (scopedWorkspacePhrases.length > 0) {
      return scopedWorkspacePhrases;
    }
    const normalized = normalizeExamplePhrases(selectedAssistant?.examplePhrases);
    return normalized.length > 0 ? normalized : fallbackExamplePhrases;
  }, [
    selectedAssistant?.examplePhrases,
    selectedWorkspace.kind,
    selectedWorkspace.primaryAssistantExamplePhrases,
  ]);
  const scopedTasks = React.useMemo(
    () => tasks.filter(task => matchesWorkspace(resolveManagedTaskSource(task), selectedWorkspace)),
    [selectedWorkspace, tasks]
  );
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
  const [proactiveExamplePhrases, setProactiveExamplePhrases] = React.useState<string[]>([]);
  const [activeLiveStreamId, setActiveLiveStreamId] = React.useState<string | null>(null);
  const [showChatDialog, setShowChatDialog] = React.useState(false);
  const [chatDialogMode, setChatDialogMode] = React.useState<'text' | 'voice'>('text');
  const [chatDialogInitialMessage, setChatDialogInitialMessage] = React.useState('');
  const [chatDialogAutoLaunch, setChatDialogAutoLaunch] = React.useState(false);
  const [chatDialogKey, setChatDialogKey] = React.useState(0);
  const { personalization: homePersonalization, setPersonalization: setHomePersonalization } =
    useHomePersonalization(agentId);
  const draftSessionPromiseRef = React.useRef<Promise<string | null> | null>(null);

  const theme = homePersonalization?.theme;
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
    if (!theme) {
      return undefined;
    }
    return {
      ...(theme.titleFontFamily ? { fontFamily: theme.titleFontFamily } : {}),
      ...(theme.titleColor ? { color: theme.titleColor } : {}),
    };
  }, [theme]);
  const descriptionStyle = React.useMemo<React.CSSProperties | undefined>(() => {
    if (!theme) {
      return undefined;
    }
    return {
      ...(theme.bodyFontFamily ? { fontFamily: theme.bodyFontFamily } : {}),
      ...(theme.subtitleColor ? { color: theme.subtitleColor } : {}),
    };
  }, [theme]);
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
  const examplePhrases = React.useMemo(
    () => mergeExamplePhrases(proactiveExamplePhrases, configuredExamplePhrases),
    [configuredExamplePhrases, proactiveExamplePhrases]
  );
  const taskRailItems = React.useMemo(
    () =>
      scopedTasks.slice(0, 8).map(task => {
        const taskName = task.name?.trim() || 'Untitled Task';
        return {
          id: `task-${task.id}`,
          title: taskName,
          icon: ListTodo,
          centerContent: true,
          compact: true,
          disabled: runTaskMutation.isPending,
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
      }),
    [runTaskMutation, scopedTasks, showError, showSuccess]
  );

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
    setProactiveExamplePhrases([]);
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
    let cancelled = false;

    const loadProactiveExamplePhrases = async () => {
      try {
        if (typeof window !== 'undefined' && (window as any).__CHAT_MODE__ === 'public') {
          setProactiveExamplePhrases([]);
          return;
        }
        const result = await chatAPI.getProactiveExamplePhrases(draftSessionId ?? null, {
          agentId,
          limit: 8,
        });
        if (!result.success || cancelled) {
          return;
        }
        const normalized = normalizeExamplePhrases(result.phrases);
        if (!cancelled) {
          setProactiveExamplePhrases(normalized);
        }
      } catch (error) {
        console.warn('[NewChatPage] Failed to load proactive example phrases:', error);
      }
    };

    void loadProactiveExamplePhrases();

    return () => {
      cancelled = true;
    };
  }, [agentId, draftSessionId]);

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
    async (phrase: string) => {
      const trimmedPhrase = phrase.trim();
      if (!trimmedPhrase) {
        return;
      }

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
          setDraft('');
          setQueuedMessages([]);
          setDraftSessionId(null);
          setCurrentView('chat');
          navigateToRemoteScopedChatSession(resolvedSessionId, { mode: 'text' });
          const sendResult = await chatAPI.sendMessage(trimmedPhrase, agentId, resolvedSessionId);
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
    },
    [
      agentId,
      canUseWindowedOverlay,
      ensureDraftSession,
      forcedReferenceId,
      loadRecentConversations,
      openOverlay,
      setCurrentView,
      showError,
    ]
  );

  const phraseRailItems = React.useMemo(
    () =>
      examplePhrases.slice(0, 8).map((phrase, index) => ({
        id: `${selectedWorkspace.id}-phrase-${index}`,
        title: phrase,
        icon: MessageSquare,
        centerContent: false,
        compact: true,
        italicTitle: false,
        onClick: () => {
          void handleExamplePhraseClick(phrase);
        },
      })),
    [examplePhrases, handleExamplePhraseClick, selectedWorkspace.id]
  );
  const suggestionRailItems = React.useMemo(
    () => [...taskRailItems, ...phraseRailItems].slice(0, 8),
    [phraseRailItems, taskRailItems]
  );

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
          const sendResult = await chatAPI.sendMessage(trimmedDraft, agentId, resolvedSessionId);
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
      setChatDialogMode('text');
      setChatDialogInitialMessage(draft);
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
      <HomePersonalizationPanel
        agentId={agentId}
        sessionId={draftSessionId}
        onPersonalizationChange={setHomePersonalization}
        personalization={homePersonalization}
      />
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

          {suggestionRailItems.length > 0 ? (
            <section className="mt-3">
              <AglitCardRail
                items={suggestionRailItems}
                animationSeconds={190}
                centerTrack={true}
              />
            </section>
          ) : null}
        </div>
      </div>

      {activeLiveStream ? (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-slate-950/65 p-4 backdrop-blur-sm">
          <div className="h-[min(78vh,720px)] w-[min(92vw,1040px)] overflow-hidden rounded-2xl border border-slate-700/70 bg-slate-950 shadow-[0_30px_120px_rgba(2,6,23,0.65)]">
            <LiveStreamWindow
              event={activeLiveStream}
              attachmentSessionId={draftSessionId ?? undefined}
              variant="full"
              onClose={() => setActiveLiveStreamId(null)}
              className="h-full"
            />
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

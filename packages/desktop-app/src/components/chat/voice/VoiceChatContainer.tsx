import type { SpeakerSegment } from '@/hooks/useAudioRecorder';
import { useAuth } from '@/hooks/useAuth';
import { executeTool } from '@/hooks/useToolsAPI';
import { useTypedTranslation } from '@/i18n';
import { useAgentStore } from '@/stores/agentStore';
import { useProviderSettingsStore } from '@/stores/providerSettingsStore';
import { useSessionConversationStore } from '@/stores/sessionConversationStore';
import {
  type TTSPhoneme,
  useApprovalHandlers,
  useTTSPlayer,
  useVoiceSession,
  useVoiceSessionStore,
} from '@/stores/voiceSessionStore';
import { getAssetPath } from '@/utils/assets';

import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';

import {
  AVATAR_MODELS,
  DEFAULT_NEW_AGENT_AVATAR_ID,
  ROOT_AGENT_AVATAR_ID,
  type SessionPausedAction,
  type ToolExecutionRecord,
  getAvatarModel,
} from '@aglit-ai/types';
import { ChevronLeft, ChevronRight } from 'lucide-react';

import MarkdownRenderer from '../../MarkdownRenderer';
import { normalizeToolIdentifier } from '../toolIdentifiers';
import {
  formatToolReasonText,
  resolvePendingApprovalRequest,
  resolvePendingToolReasonOnly,
  resolveToolReason,
} from '../utils/toolReason';
import { UserInfoForSubstitution, stripAllTTSFormatting } from '../utils/ttsTextUtils';
import { AvatarScene } from './AvatarScene';
import { type AvatarAnimation, useAvatarController } from './useAvatarController';

// Debug logging for voice mode state transitions
// Enable with: AGLIT_VOICE_DEBUG=1 pnpm run dev
const VOICE_DEBUG =
  typeof window !== 'undefined' &&
  (window as { AGLIT_VOICE_DEBUG?: boolean }).AGLIT_VOICE_DEBUG === true;
const voiceDebugLog = (...args: unknown[]): void => {
  if (VOICE_DEBUG) {
    console.log('[VoiceMode]', ...args);
  }
};

// Module-level tracking for intro phrases to persist across HMR and component remounts
// Key format: `${agentId}:${sessionId}` - tracks if intro was queued for this agent/session
// For lazy sessions (no sessionId yet), we use a unique mount ID to allow intros on each new dialog open
const introQueuedForSession = new Map<string, boolean>();
let mountIdCounter = 0;

function trackIntroQueued(agentId: string, sessionId: string | null, mountId: string): void {
  // When we have a real sessionId, use that; otherwise use mountId for lazy sessions
  const key = sessionId ? `${agentId}:${sessionId}` : `${agentId}:mount:${mountId}`;
  introQueuedForSession.set(key, true);
}

function wasIntroQueued(agentId: string, sessionId: string | null, mountId: string): boolean {
  // Check both the session key and the mount key (for lazy session that gets upgraded)
  const sessionKey = sessionId ? `${agentId}:${sessionId}` : null;
  const mountKey = `${agentId}:mount:${mountId}`;
  return (
    (sessionKey !== null && introQueuedForSession.has(sessionKey)) ||
    introQueuedForSession.has(mountKey)
  );
}

function generateMountId(): string {
  return `${++mountIdCounter}`;
}

// Speaker colors for different speakers in diarization
const SPEAKER_COLORS = [
  { bg: 'bg-blue-500/20', text: 'text-blue-400', border: 'border-blue-500/30' },
  { bg: 'bg-green-500/20', text: 'text-green-400', border: 'border-green-500/30' },
  { bg: 'bg-purple-500/20', text: 'text-purple-400', border: 'border-purple-500/30' },
  { bg: 'bg-amber-500/20', text: 'text-amber-400', border: 'border-amber-500/30' },
  { bg: 'bg-pink-500/20', text: 'text-pink-400', border: 'border-pink-500/30' },
  { bg: 'bg-cyan-500/20', text: 'text-cyan-400', border: 'border-cyan-500/30' },
];

/** Get a consistent color for a speaker ID */
function getSpeakerColor(speakerId: string): (typeof SPEAKER_COLORS)[0] {
  // Extract number from "SPEAKER_00" format
  const match = speakerId.match(/(\d+)$/);
  const index = match ? parseInt(match[1], 10) : 0;
  return SPEAKER_COLORS[index % SPEAKER_COLORS.length];
}

/** Format speaker label for display */
function formatSpeakerLabel(speakerId: string): string {
  // Convert "SPEAKER_00" to "User 1"
  const match = speakerId.match(/(\d+)$/);
  if (match) {
    return `User ${parseInt(match[1], 10) + 1}`;
  }
  return speakerId;
}

function formatSpeakerTags(text: string): string {
  return text.replace(/\[SPEAKER_(\d+)\]:/g, (_match, idx) => {
    const number = Number.parseInt(idx, 10);
    if (Number.isNaN(number)) {
      return '[SPEAKER_00]:';
    }
    return `User ${number + 1}:`;
  });
}

function normalizeUserQueueText(text: string): string {
  return text
    .replace(/\[SPEAKER_\d+\]:/gi, '')
    .replace(/^you:\s*/i, '')
    .replace(/^user\s+\d+:\s*/i, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function normalizeSessionId(value?: string | null): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  if (!trimmed || trimmed.toLowerCase() === 'hidden') {
    return null;
  }
  return trimmed;
}

/** Check if there are multiple unique speakers */
function hasMultipleSpeakers(segments: SpeakerSegment[]): boolean {
  if (segments.length === 0) return false;
  const uniqueSpeakers = new Set(segments.map(s => s.speaker));
  return uniqueSpeakers.size > 1;
}

/** Phoneme timing for lip sync */
type SpeakAudioInfo = {
  audioPath: string;
  playedLocally: boolean;
  streamed?: boolean;
  phonemes?: TTSPhoneme[];
};

function extractSpeakAudioInfo(
  value: unknown,
  visited: Set<unknown> = new Set()
): SpeakAudioInfo | null {
  if (!value) return null;

  if (Array.isArray(value)) {
    for (const entry of value) {
      const nested = extractSpeakAudioInfo(entry, visited);
      if (nested) return nested;
    }
    return null;
  }

  if (typeof value !== 'object') {
    return null;
  }

  if (visited.has(value)) {
    return null;
  }
  visited.add(value);

  const record = value as Record<string, unknown>;
  if (typeof record.audioPath === 'string') {
    let phonemes: TTSPhoneme[] | undefined;
    if (Array.isArray(record.phonemes)) {
      phonemes = record.phonemes.filter(
        (p): p is TTSPhoneme =>
          typeof p === 'object' &&
          p !== null &&
          typeof (p as any).phoneme === 'string' &&
          typeof (p as any).start === 'number' &&
          typeof (p as any).end === 'number'
      );
    }
    return {
      audioPath: record.audioPath,
      playedLocally: record.playedLocally === true,
      streamed: record.streamed === true,
      phonemes,
    };
  }

  const nestedSources: unknown[] = [
    record._meta,
    record.result,
    record.response,
    record.data,
    record.payload,
  ];

  if (Array.isArray(record.content)) {
    nestedSources.push(record.content);
  }

  for (const source of nestedSources) {
    if (!source) continue;
    const nested = extractSpeakAudioInfo(source, visited);
    if (nested) return nested;
  }

  return null;
}

function resolveSpeakAudioFromExecution(execution: ToolExecutionRecord): SpeakAudioInfo | null {
  const rawResolvedId =
    typeof execution.metadata?.resolvedToolId === 'string'
      ? execution.metadata.resolvedToolId
      : execution.toolName;
  let normalizedId = normalizeToolIdentifier(rawResolvedId);
  if (!normalizedId) {
    normalizedId = normalizeToolIdentifier(execution.toolName);
  }

  const isSpeakTool =
    normalizedId === 'p1_system_speak' ||
    (normalizedId === 'p1_system' && execution.arguments?.action === 'speak') ||
    (normalizedId === 'p1_avatar' && execution.arguments?.action === 'speak');
  if (!isSpeakTool) {
    return null;
  }

  const candidateSources: unknown[] = [
    execution.result,
    execution.metadata,
    (execution as any)._meta,
    (execution as any).fullToolData,
    (execution as any).fullToolData?.response,
    (execution as any).fullToolData?.response?._meta,
    (execution as any).fullToolData?.response?._meta?.result,
    (execution as any).fullToolData?.response?.content,
  ];

  for (const source of candidateSources) {
    const resolved = extractSpeakAudioInfo(source);
    if (resolved) {
      return resolved;
    }
  }

  return null;
}

/** Speech priority scores - higher = speak first */
type SpeechPriority = 'intro' | 'ack' | 'tool' | 'thought';

function getPriorityScore(priority: SpeechPriority): number {
  switch (priority) {
    case 'intro':
      return 100; // Introduction phrases
    case 'ack':
      return 90; // Quick acknowledgments ("On it!", "Got it!")
    case 'tool':
      return 50; // Tool reason announcements
    case 'thought':
      return 10; // LLM streaming text (lowest)
    default:
      return 0;
  }
}

/** User message item for the message queue */
export type UserMessageItem = { id: string; text: string; timestamp: number; fading: boolean };

/** Message display and fade duration constants */
export const MESSAGE_DISPLAY_MS = 5000; // Show for 5 seconds
export const MESSAGE_FADE_MS = 1000; // Fade out over 1 second

type AvatarPhase = 'entering' | 'listening' | 'thinking' | 'speaking' | 'idle';

/** Animation marker from TTS response - synced with speech */
interface TTSAnimation {
  name: string;
  time: number;
  loop?: boolean;
  duration?: number;
}

interface VoiceChatContainerProps {
  /** Session ID for the chat (null when session not yet created - lazy session) */
  sessionId: string | null;
  /** Agent ID for tool execution - also used to read agent data from store */
  agentId?: string;
  /** Optional agent config override (for remote chat where agent is not in store) */
  agentConfigOverride?: {
    name?: string;
    picture?: string | null;
    introductionPhrases?: string[];
    providerSettings?: {
      avatarModel?: string | null;
      avatarScene?: string | null;
    };
  } | null;
  /** Skip playing intro phrase when avatar loads (e.g., wake word summon with message) */
  skipIntroPhrase?: boolean;
}

export const VoiceChatContainer = memo(function VoiceChatContainer({
  sessionId,
  agentId,
  agentConfigOverride = null,
  skipIntroPhrase = false,
}: VoiceChatContainerProps) {
  // ============================================================================
  // READ STATE FROM STORES
  // State is read directly from stores to eliminate prop drilling from ChatDialog.
  // - voiceSessionStore: recording, TTS, transcription, session metadata
  // - liveStreamStore: live streams for the session
  // - providerSettingsStore: global avatar settings
  // - agentStore: agent config (avatar model/scene settings)
  // - sessionConversationStore: session data (messages, scene state)
  // ============================================================================
  const resolvedSessionId = normalizeSessionId(sessionId) ?? null;
  const storeState = useVoiceSession(resolvedSessionId ?? '');
  const voiceAssistantResponse = storeState.voiceAssistantResponse ?? null;

  // Store actions for triggering callbacks (replaces callback props)
  const triggerSuggestion = useVoiceSessionStore(s => s.triggerSuggestion);
  const setShowReasoningDialog = useVoiceSessionStore(s => s.setShowReasoningDialog);
  const setPhonemeSchedule = useVoiceSessionStore(s => s.setPhonemeSchedule);

  // TTS player from store (registered by ChatDialog)
  const onPlayTTS = useTTSPlayer(resolvedSessionId ?? undefined);

  // Read streamingText and agentName from voiceSessionStore
  const streamingText = storeState.streamingOutput ?? undefined;
  const agentName = storeState.agentName ?? 'Assistant';

  // Read agent data from agentStore (for avatar settings, intro phrases, follow-ups)
  // Falls back to agentConfigOverride for remote chat where agent is not in store
  const agents = useAgentStore(state => state.agents);
  const agentFromStore = useMemo(
    () => (agentId ? agents.find(a => a.id === agentId) : undefined),
    [agents, agentId]
  );
  const agent = agentConfigOverride ?? agentFromStore;
  const avatarModelOverride = agent?.providerSettings?.avatarModel ?? null;
  const avatarSceneOverride = agent?.providerSettings?.avatarScene ?? null;
  const introductionPhrases = useMemo(
    () => agent?.introductionPhrases ?? [],
    [agent?.introductionPhrases]
  );
  const fillerPhrases = useMemo(
    () => agentFromStore?.fillerPhrases ?? [],
    [agentFromStore?.fillerPhrases]
  );
  // Voice mode doesn't show example phrases - they're only shown in chat mode
  // This is intentionally empty to match desktop app behavior
  const suggestedFollowUps: string[] = [];

  // Get user info for variable substitution in dialog text
  const { user } = useAuth();
  const userInfoForSubstitution = useMemo(
    (): UserInfoForSubstitution => ({
      firstName: user?.firstName,
      lastName: user?.lastName,
      name:
        user?.firstName && user?.lastName ? `${user.firstName} ${user.lastName}` : user?.firstName,
      email: user?.email,
    }),
    [user?.firstName, user?.lastName, user?.email]
  );

  // Read session data from sessionConversationStore
  const getConversation = useSessionConversationStore(state => state.getConversation);
  const appendConversationMessage = useSessionConversationStore(state => state.appendMessage);
  const updateLastAssistantMessage = useSessionConversationStore(
    state => state.updateLastAssistantMessage
  );
  const conversation = useMemo(
    () => (resolvedSessionId ? getConversation(resolvedSessionId) : null),
    [resolvedSessionId, getConversation]
  );
  const hasExistingMessages = useMemo(() => {
    const msgs = conversation?.messages;
    if (!msgs) return false;
    // Treat any prior message (user or assistant) as existing history to avoid replaying intro
    return msgs.length > 0;
  }, [conversation?.messages]);
  const initialSceneState = conversation?.sessionContext?.sceneState ?? null;
  const restoredDialogContent = useMemo(() => {
    const sessionDialog = conversation?.sessionContext?.lastDialogContent;
    if (sessionDialog && sessionDialog.trim()) {
      return sessionDialog;
    }
    const messages = conversation?.messages ?? [];
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const message = messages[i];
      if (message.role !== 'assistant') {
        continue;
      }
      if (message.hidden) {
        continue;
      }
      const content = typeof message.content === 'string' ? message.content.trim() : '';
      if (!content) {
        continue;
      }
      const metadata = message.metadata as
        | { fromVoiceReasoning?: boolean; fromVoiceToolReason?: boolean; isReasoning?: boolean }
        | undefined;
      if (metadata?.fromVoiceReasoning || metadata?.fromVoiceToolReason || metadata?.isReasoning) {
        continue;
      }
      return content;
    }
    return null;
  }, [conversation?.messages, conversation?.sessionContext?.lastDialogContent]);
  const initialDialogContent = restoredDialogContent ?? null;
  const conversationHydrated = Boolean(conversation);

  const lastPersistedAssistantRef = useRef<string | null>(null);

  const upsertReasoningMessage = useCallback(
    (text: string, source: 'tool' | 'reasoning') => {
      if (!resolvedSessionId) return;
      const trimmed = text.trim();
      if (!trimmed) return;

      const store = useSessionConversationStore.getState();
      const existingConversation = store.getConversation(resolvedSessionId);
      const lastMessage =
        existingConversation?.messages?.[existingConversation.messages.length - 1];
      const lastContent =
        typeof lastMessage?.content === 'string' ? lastMessage.content.trim() : '';
      const lastMetadata = lastMessage?.metadata as
        | { fromVoiceReasoning?: boolean; fromVoiceToolReason?: boolean }
        | undefined;
      const isSameSource =
        lastMessage?.role === 'assistant' &&
        lastMessage.messageType === 'thought' &&
        (source === 'reasoning'
          ? lastMetadata?.fromVoiceReasoning === true
          : lastMetadata?.fromVoiceToolReason === true);

      if (isSameSource) {
        if (lastContent === trimmed) {
          return;
        }
        updateLastAssistantMessage(resolvedSessionId, trimmed);
        return;
      }

      if (
        lastMessage?.role === 'assistant' &&
        lastMessage.messageType === 'thought' &&
        lastContent === trimmed
      ) {
        return;
      }

      appendConversationMessage(resolvedSessionId, {
        role: 'assistant',
        content: trimmed,
        timestamp: new Date(),
        messageType: 'thought',
        metadata: {
          isReasoning: true,
          ...(source === 'reasoning'
            ? { fromVoiceReasoning: true }
            : { fromVoiceToolReason: true }),
        },
      });
    },
    [appendConversationMessage, resolvedSessionId, updateLastAssistantMessage]
  );

  const upsertAssistantMessage = useCallback(
    (text: string) => {
      if (!resolvedSessionId) return;
      const trimmed = text.trim();
      if (!trimmed) return;
      if (lastPersistedAssistantRef.current === trimmed) {
        return;
      }
      lastPersistedAssistantRef.current = trimmed;

      const store = useSessionConversationStore.getState();
      const existingConversation = store.getConversation(resolvedSessionId);
      const lastMessage =
        existingConversation?.messages?.[existingConversation.messages.length - 1];
      const lastContent =
        typeof lastMessage?.content === 'string' ? lastMessage.content.trim() : '';
      const lastIsThought =
        lastMessage?.role === 'assistant' && lastMessage.messageType === 'thought';

      if (lastIsThought) {
        if (lastContent === trimmed) {
          return;
        }
        appendConversationMessage(resolvedSessionId, {
          role: 'assistant',
          content: trimmed,
          timestamp: new Date(),
          metadata: {
            fromVoiceAssistant: true,
          },
        });
        return;
      }

      if (lastMessage?.role === 'assistant' && lastContent === trimmed) {
        return;
      }

      if (!lastMessage || lastMessage.role !== 'assistant') {
        appendConversationMessage(resolvedSessionId, {
          role: 'assistant',
          content: trimmed,
          timestamp: new Date(),
          metadata: {
            fromVoiceAssistant: true,
          },
        });
        return;
      }

      updateLastAssistantMessage(resolvedSessionId, trimmed);
    },
    [appendConversationMessage, resolvedSessionId, updateLastAssistantMessage]
  );

  const playedSpeakAudioRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    playedSpeakAudioRef.current.clear();
  }, [resolvedSessionId]);

  // Play speak tool audio (non-UI) and push phoneme schedule to the store
  // Only run in main window - overlay window should not play TTS from tool executions
  // (the main window handles playback, overlay just shows the avatar)
  useEffect(() => {
    // Skip in overlay window to prevent duplicate audio playback
    const isOverlay = typeof window !== 'undefined' && !!(window as any).avatarOverlayAPI;
    if (isOverlay) return;

    if (!resolvedSessionId || !onPlayTTS) return;
    const executions = conversation?.toolExecutions ?? [];
    if (executions.length === 0) {
      console.log('[VoiceChat] No tool executions yet for TTS scan', {
        sessionId: resolvedSessionId,
      });
      return;
    }

    for (const execution of executions) {
      if (!execution?.id || playedSpeakAudioRef.current.has(execution.id)) continue;
      const source = (execution.metadata as Record<string, unknown> | undefined)?.source;
      if (source === 'user' || source === 'ui') continue;
      const reason = execution.arguments?.x_aglit_ai_tool_reason;
      if (typeof reason === 'string' && reason.trim().startsWith('UI:')) continue;

      const audioInfo = resolveSpeakAudioFromExecution(execution);
      if (!audioInfo || !audioInfo.audioPath || audioInfo.playedLocally || audioInfo.streamed) {
        continue;
      }

      playedSpeakAudioRef.current.add(execution.id);
      console.log('[VoiceChat] TTS playback from tool execution', {
        sessionId: resolvedSessionId,
        toolId: execution.id,
        toolName: execution.toolName,
        audioPath: audioInfo.audioPath,
        streamed: audioInfo.streamed,
      });
      if (audioInfo.phonemes?.length) {
        setPhonemeSchedule(resolvedSessionId, audioInfo.phonemes, Date.now());
      }
      void onPlayTTS(audioInfo.audioPath);
      console.log('[VoiceChat] onPlayTTS invoked', {
        sessionId: resolvedSessionId,
        audioPath: audioInfo.audioPath,
      });
    }
  }, [conversation?.toolExecutions, onPlayTTS, setPhonemeSchedule, resolvedSessionId]);

  // Reserved for future approval-mode-aware voice features
  void useProviderSettingsStore(state => state.toolApprovalMode);

  // Recording state from store
  const effectiveIsRecording = storeState.recordingState === 'recording';
  const effectiveIsProcessing = storeState.recordingState === 'processing';
  const effectiveMicAudioLevel = storeState.micAudioLevel;

  // TTS state from store
  const effectiveIsTTSPlaying = storeState.isTTSPlaying;
  const effectivePhonemeSchedule = storeState.phonemeSchedule ?? [];
  const effectiveAudioStartTime = storeState.audioStartTime ?? null;
  const effectiveTTSAudioLevel = storeState.ttsAudioLevel;

  // Computed audio level (uses TTS when playing, otherwise mic)
  const effectiveAudioLevel = effectiveIsTTSPlaying
    ? effectiveTTSAudioLevel
    : effectiveMicAudioLevel;

  // Transcription state from store
  const effectiveVoiceTranscription = storeState.voiceTranscription ?? null;
  const effectiveLastUserMessage = storeState.lastUserMessage ?? null;
  const effectiveSpeakerSegments = storeState.speakerSegments;
  const effectiveVoiceError = storeState.voiceError ?? null;

  // Session state from store
  const effectiveIsLoading = storeState.isLoading;

  // Approval state from store
  const pendingApprovalFromStore = storeState.pendingApproval ?? null;
  const effectiveIsApproving = storeState.isApproving;
  const effectiveIsRejecting = storeState.isRejecting;
  const [stickyPendingApproval, setStickyPendingApproval] = useState<SessionPausedAction | null>(
    null
  );

  useEffect(() => {
    if (pendingApprovalFromStore) {
      setStickyPendingApproval(pendingApprovalFromStore);
      if (pendingApprovalFromStore.status !== 'pending') {
        const timeoutId = setTimeout(() => setStickyPendingApproval(null), 100);
        return () => clearTimeout(timeoutId);
      }
      return;
    }
    setStickyPendingApproval(prev => (prev && prev.status === 'pending' ? prev : null));
  }, [pendingApprovalFromStore]);

  const effectivePendingApproval = pendingApprovalFromStore ?? stickyPendingApproval;

  // Approval handlers from store (registered by ChatDialog)
  const {
    onApproveTool: onApprovePendingTool,
    onRejectTool: onRejectPendingTool,
    onViewApprovalDetails,
  } = useApprovalHandlers(resolvedSessionId ?? undefined);

  // Wake word state from store
  const effectiveIsWakeWordListening = storeState.isWakeWordListening;
  const pendingWakeWordMessage = storeState.pendingWakeWordMessage ?? null;
  const wakeWordMessageDispatched = storeState.wakeWordMessageDispatched;

  // Queued message filler trigger (set by controller when message is queued during active response)
  const pendingQueuedMessageFiller = storeState.pendingQueuedMessageFiller;
  const clearQueuedMessageFiller = useVoiceSessionStore(state => state.clearQueuedMessageFiller);

  // UI configuration from store (set by ChatDialog)
  const disableSpeechQueue = storeState.voiceServerLoopEnabled;
  const compact = storeState.isCompact;
  const triggerGreeting = storeState.greetingTrigger;

  // Translation hook - unused now but keeping import for future i18n
  void useTypedTranslation;
  // Unique mount ID for this component instance - used to track intro across lazy session upgrades
  const mountIdRef = useRef<string>(generateMountId());
  const containerRef = useRef<HTMLDivElement>(null);
  const dialogScrollRef = useRef<HTMLDivElement>(null);
  const globalAvatarScene = useProviderSettingsStore(state => state.avatarScene);
  // Use agent-specific avatar if provided, otherwise use agent-appropriate default
  // Root agent gets 'aglit' avatar, other agents get 'vroid-sample-a'
  const avatarModel =
    avatarModelOverride ??
    (agentId === 'root-agent' ? ROOT_AGENT_AVATAR_ID : DEFAULT_NEW_AGENT_AVATAR_ID);
  const avatarScene = avatarSceneOverride ?? globalAvatarScene;
  const [isLoaded, setIsLoaded] = useState(false);
  const [loadingProgress, setLoadingProgress] = useState(0);
  const [phase, setPhase] = useState<AvatarPhase>('entering');
  const [choicePage, setChoicePage] = useState(0);
  const CHOICES_PER_PAGE = 3;

  // =========== USER MESSAGE QUEUE ===========
  // Queue of user messages that fade away after a delay
  const [userMessageQueue, setUserMessageQueue] = useState<UserMessageItem[]>([]);

  // =========== UNIFIED SPEECH QUEUE ===========
  // Single queue for all speech sources: intro, tool reason, LLM thoughts
  // Replaces the 3 independent TTS effects that caused race conditions
  type SpeechItem = { text: string; priority: SpeechPriority; id: string };
  const [speechQueue, setSpeechQueue] = useState<SpeechItem[]>([]);
  const isProcessingSpeechRef = useRef(false);
  const lastAckQueuedAtRef = useRef<number>(0);
  // Track if we're currently playing intro TTS (for greeting animation)
  const [isPlayingIntro, setIsPlayingIntro] = useState(false);
  // Track if user sent a message and we're waiting for LLM response
  // This is separate from isLoading which just reflects session state
  const [isWaitingForResponse, setIsWaitingForResponse] = useState(false);
  // Briefly suppress filler phrases after explicit approvals to avoid awkward "Sure, give me a sec"
  const fillerSuppressionUntilRef = useRef(0);
  const suppressFillerAfterApproval = useCallback(() => {
    // Suppress filler for a short window; reset after first use
    fillerSuppressionUntilRef.current = Date.now() + 4000;
  }, []);
  const lastFillerQueuedAtRef = useRef(0);
  const lastFillerKeyRef = useRef<string | null>(null);
  // Current/last spoken text for dialog display - initialize from persisted content if available
  const [dialogText, setDialogText] = useState<string | null>(initialDialogContent ?? null);
  // Store last non-null message to show when dialogText is cleared
  const lastMessageRef = useRef<string | null>(initialDialogContent ?? null);
  // Timer for delayed dialogText clearing (handles TTS gaps between sentences)
  const clearDialogTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Helper to update dialog text — cancels any pending delayed clear
  // Note: Dialog content persistence has been removed as part of prop reduction
  const updateDialogText = useCallback((text: string) => {
    console.log('[VoiceChat] updateDialogText called:', text?.slice(0, 50));
    if (clearDialogTimerRef.current) {
      clearTimeout(clearDialogTimerRef.current);
      clearDialogTimerRef.current = null;
    }
    setDialogText(text);
    if (text) {
      lastMessageRef.current = text;
    }
  }, []);

  const avatarController = useAvatarController(resolvedSessionId ?? undefined);
  const {
    currentEmotion,
    currentAnimation,
    isSpeaking,
    sceneState,
    toolExecutionState,
    currentToolReason,
    isAnyToolActive,
    lastToolActivity,
    setAnimation,
    setEmotion,
    restoreSceneState,
    onAnimationComplete: baseOnAnimationComplete,
  } = avatarController;
  const avatarSpeakingText = avatarController.speakingText;

  useEffect(() => {
    if (!restoredDialogContent) {
      return;
    }
    if (dialogText || voiceAssistantResponse) {
      return;
    }
    updateDialogText(restoredDialogContent);
  }, [dialogText, voiceAssistantResponse, restoredDialogContent, updateDialogText]);

  // Persist tool reasons and model reasoning to the conversation store for the reasoning dialog.
  useEffect(() => {
    if (!currentToolReason) return;
    const hasRecentToolActivity = isAnyToolActive || Date.now() - lastToolActivity < 3000;
    if (hasRecentToolActivity) {
      upsertReasoningMessage(currentToolReason, 'tool');
      return;
    }
    upsertReasoningMessage(currentToolReason, 'reasoning');
  }, [currentToolReason, isAnyToolActive, lastToolActivity, upsertReasoningMessage]);

  // Sync speaking text from controller to dialogText for immediate text display
  // This allows backend to emit text via speak_text event before TTS completes
  useEffect(() => {
    if (avatarSpeakingText) {
      // Cancel any pending delayed clear — new speech arrived
      if (clearDialogTimerRef.current) {
        clearTimeout(clearDialogTimerRef.current);
        clearDialogTimerRef.current = null;
      }
      setDialogText(avatarSpeakingText);
      lastMessageRef.current = avatarSpeakingText;
    }
  }, [avatarSpeakingText]);

  // Wrap onAnimationComplete to pass through to base handler
  const wrappedOnAnimationComplete = useCallback(
    (animation: string) => {
      baseOnAnimationComplete(animation as any);
    },
    [baseOnAnimationComplete]
  );

  // =========== QUEUE SPEECH CALLBACK ===========
  // Add text to speech queue - skips empty strings
  const queueSpeech = useCallback((text: string, priority: SpeechPriority) => {
    const trimmed = text?.trim();
    if (!trimmed) return;
    if (priority === 'ack') {
      const now = Date.now();
      if (now - lastAckQueuedAtRef.current < 6000) {
        return;
      }
      lastAckQueuedAtRef.current = now;
    }
    if (priority === 'ack' || priority === 'intro') {
      console.log('[SpeechQueue] Queued:', {
        priority,
        text: trimmed.slice(0, 120),
      });
    }
    setSpeechQueue(prev => [...prev, { text: trimmed, priority, id: crypto.randomUUID() }]);
  }, []);

  // =========== ANIMATION DEDUPLICATION ===========
  // Prevents same animation from being triggered twice within 500ms
  // This handles cases where animations might come from multiple sources:
  // - Main window and overlay window both processing the same event
  // - Tool response and SSE event both triggering the same animation
  const lastScheduledAnimationRef = useRef<{ name: string; time: number } | null>(null);
  const scheduleAnimationDeduped = useCallback(
    (animName: string, delayMs: number, durationMs?: number, isLoop?: boolean) => {
      const now = Date.now();
      const last = lastScheduledAnimationRef.current;

      // Skip if same animation was scheduled within 500ms
      if (last && last.name === animName && now - last.time < 500) {
        console.log(
          `[AvatarMode] Skipping duplicate animation: ${animName} (scheduled ${now - last.time}ms ago)`
        );
        return;
      }

      lastScheduledAnimationRef.current = { name: animName, time: now };

      const timer = setTimeout(() => {
        console.log(`[AvatarMode] Triggering animation: ${animName}`);
        setAnimation(animName as AvatarAnimation);
        // If animation has a specific duration and not looping, return to idle after
        if (durationMs && !isLoop) {
          setTimeout(() => setAnimation('idle'), durationMs);
        }
      }, delayMs);

      return timer;
    },
    [setAnimation]
  );

  // =========== SPEECH QUEUE PROCESSOR ===========
  // Ref stores the latest onPlayTTS callback for use inside the async processor
  const onPlayTTSRef = useRef(onPlayTTS);
  useEffect(() => {
    onPlayTTSRef.current = onPlayTTS;
  }, [onPlayTTS]);

  // Single effect that processes the queue sequentially with priority ordering
  // IMPORTANT: onPlayTTS is in dependencies so effect re-runs when TTS becomes available
  // This ensures queued intro phrases are processed once useAudioRecorder initializes
  // Only run in main window - overlay receives TTS via WebSocket streaming
  useEffect(() => {
    // Skip in overlay window to prevent duplicate TTS playback
    const isOverlay = typeof window !== 'undefined' && !!(window as any).avatarOverlayAPI;
    if (isOverlay) return;

    const playTTS = onPlayTTS; // Use prop directly for the availability check
    console.log(
      `[SpeechQueue] Check: queue=${speechQueue.length} processing=${isProcessingSpeechRef.current} agentId=${!!agentId} playTTS=${!!playTTS}`
    );

    if (speechQueue.length === 0) return;
    if (isProcessingSpeechRef.current) return;
    if (!agentId || !playTTS) {
      console.log('[SpeechQueue] Waiting for:', !agentId ? 'agentId' : 'playTTS');
      return;
    }

    isProcessingSpeechRef.current = true;

    // Pick highest priority item (not FIFO!)
    const current = speechQueue.reduce((highest, item) =>
      getPriorityScore(item.priority) > getPriorityScore(highest.priority) ? item : highest
    );

    console.log('[SpeechQueue] Processing:', current.priority, '-', current.text.slice(0, 120));

    // Track intro playback for greeting animation
    if (current.priority === 'intro') {
      setIsPlayingIntro(true);
    }

    // Only show text immediately if it doesn't contain template syntax
    // Text with ${...} patterns will be shown after backend substitutes variables
    if (!current.text.includes('${')) {
      updateDialogText(current.text);
    }

    void (async () => {
      try {
        const result = await executeTool({
          toolName: 'p1_avatar',
          args: {
            action: 'speak',
            text: current.text,
            use_cached: current.priority === 'intro' || current.priority === 'ack',
          },
          x_aglit_ai_tool_reason: `UI: Speak ${current.priority}`,
          agentId,
          // Use sessionId to match the voice WebSocket session for TTS streaming
          sessionId: resolvedSessionId ?? undefined,
        });

        if (result.success) {
          const data = result.data as
            | {
                audioPath?: string;
                streamed?: boolean;
                animations?: TTSAnimation[];
                phonemes?: TTSPhoneme[];
                text?: string; // Processed text with variables substituted
              }
            | undefined;
          const audioPath = data?.audioPath;

          // Update dialog with processed text (variables substituted) and persist
          if (data?.text) {
            updateDialogText(data.text);
          }

          // Schedule animations from TTS markers (e.g., ${action:wave}, ${action:nod:loop})
          // Uses deduped scheduler to prevent double-triggering if same animation
          // was already scheduled from another source
          if (data?.animations && data.animations.length > 0) {
            console.log('[SpeechQueue] Scheduling animations:', data.animations);
            for (const anim of data.animations) {
              scheduleAnimationDeduped(
                anim.name,
                anim.time * 1000,
                anim.duration ? anim.duration * 1000 : undefined,
                anim.loop
              );
            }
          }

          // Skip if already streamed via WebSocket (audioPath will be 'streamed')
          if (audioPath && audioPath !== 'streamed' && !data?.streamed) {
            console.log('[SpeechQueue] Playing audio from file');
            // Set phoneme schedule for lip sync before playing audio
            if (data?.phonemes?.length && resolvedSessionId) {
              console.log(
                '[SpeechQueue] Setting phoneme schedule:',
                data.phonemes.length,
                'phonemes'
              );
              setPhonemeSchedule(resolvedSessionId, data.phonemes, Date.now());
            }
            await onPlayTTSRef.current?.(audioPath);
          } else if (data?.streamed) {
            console.log('[SpeechQueue] Audio already played via WebSocket');
          }
        } else {
          console.error('[SpeechQueue] TTS failed:', result.error);
        }
      } catch (err) {
        console.error('[VoiceChatContainer] Speech error:', err);
      } finally {
        // Note: Don't clear isPlayingIntro here - it gets cleared when TTS playback
        // actually finishes (tracked by isTTSPlaying going false)
        // Remove the processed item by ID (not index, since we picked by priority)
        setSpeechQueue(prev => prev.filter(item => item.id !== current.id));
        isProcessingSpeechRef.current = false;
      }
    })();
  }, [
    speechQueue,
    agentId,
    sessionId,
    resolvedSessionId,
    updateDialogText,
    onPlayTTS,
    scheduleAnimationDeduped,
  ]);

  // Clear isPlayingIntro and dialogText when TTS playback actually finishes.
  // Uses a delayed clear (2s) to handle gaps between TTS sentences — isTTSPlaying
  // can briefly go false between chunks, and an immediate clear would flash away
  // the spoken text mid-sentence. The timer is cancelled if TTS resumes.
  const wasTTSPlayingRef = useRef(false);
  useEffect(() => {
    if (effectiveIsTTSPlaying) {
      wasTTSPlayingRef.current = true;
      // TTS resumed — cancel any pending clear
      if (clearDialogTimerRef.current) {
        clearTimeout(clearDialogTimerRef.current);
        clearDialogTimerRef.current = null;
      }
    } else if (wasTTSPlayingRef.current) {
      // TTS just stopped (may be a gap or truly finished)
      console.log('[VoiceChat] TTS stopped, scheduling delayed clear', {
        isPlayingIntro,
        queueLength: speechQueue.length,
      });
      if (isPlayingIntro) {
        setIsPlayingIntro(false);
      }
      wasTTSPlayingRef.current = false;
      // Delay clearing dialogText to handle gaps between TTS sentences.
      // If TTS resumes within 2s the timer is cancelled above.
      if (speechQueue.length === 0 && !clearDialogTimerRef.current) {
        clearDialogTimerRef.current = setTimeout(() => {
          clearDialogTimerRef.current = null;
          console.log('[VoiceChat] Clearing dialogText (delayed, queue empty)');
          setDialogText(null);
        }, 2000);
      }
    }
  }, [effectiveIsTTSPlaying, isPlayingIntro, speechQueue.length]);

  // Cleanup timer on unmount
  useEffect(() => {
    return () => {
      if (clearDialogTimerRef.current) {
        clearTimeout(clearDialogTimerRef.current);
      }
    };
  }, []);

  // Restore persisted scene state when opening a saved session
  const hasRestoredSceneRef = useRef<string | null>(null);
  useEffect(() => {
    // Reset restoration flag when sessionId changes
    if (sessionId !== hasRestoredSceneRef.current) {
      hasRestoredSceneRef.current = null;
    }
  }, [sessionId]);

  useEffect(() => {
    if (initialSceneState && hasRestoredSceneRef.current !== sessionId) {
      restoreSceneState({
        background: initialSceneState.background ?? null,
        lighting: initialSceneState.lighting ?? null,
        spawnedObjects: initialSceneState.spawnedObjects ?? [],
        materialModifications: [],
      });
      hasRestoredSceneRef.current = sessionId;
    }
  }, [initialSceneState, restoreSceneState, sessionId]);

  // Trigger greeting animation on focus (when triggerGreeting increments)
  const prevTriggerGreetingRef = useRef(triggerGreeting);
  useEffect(() => {
    if (
      triggerGreeting !== undefined &&
      prevTriggerGreetingRef.current !== triggerGreeting &&
      isLoaded &&
      phase !== 'entering'
    ) {
      // Play greeting animation for ~2 seconds
      scheduleAnimationDeduped('greeting', 0, 2000, false);
    }
    prevTriggerGreetingRef.current = triggerGreeting;
  }, [triggerGreeting, isLoaded, phase, scheduleAnimationDeduped]);

  const trimmedFollowUps = useMemo(
    () =>
      suggestedFollowUps
        .map(phrase => (typeof phrase === 'string' ? phrase.trim() : ''))
        .filter(Boolean),
    [suggestedFollowUps]
  );
  // Hide suggestions when user has sent a message (voice or text)
  const hasUserMessage = userMessageQueue.length > 0 || effectiveIsProcessing || effectiveIsLoading;

  const showFollowUpList =
    trimmedFollowUps.length > 0 && isLoaded && phase !== 'entering' && !hasUserMessage;

  const pendingApprovalStatus = effectivePendingApproval?.status;
  const showApprovalActions = Boolean(
    effectivePendingApproval && (!pendingApprovalStatus || pendingApprovalStatus === 'pending')
  );
  const isManualApproval =
    effectivePendingApproval?.type === 'manual' &&
    (!pendingApprovalStatus || pendingApprovalStatus === 'pending');
  const manualActions: Array<{ label?: string }> = isManualApproval
    ? ((effectivePendingApproval?.manualActions as Array<{ label?: string }> | undefined) ?? [])
    : [];
  const approvalPrimaryLabel = isManualApproval ? (manualActions[0]?.label ?? 'Done') : 'Approve';
  const approvalSecondaryLabel = isManualApproval
    ? (manualActions[1]?.label ?? manualActions[0]?.label ?? 'Find alternative')
    : 'Reject';
  const approvalRequestText = useMemo(
    () => resolvePendingApprovalRequest(effectivePendingApproval),
    [effectivePendingApproval]
  );
  const pendingToolReasonText = useMemo(() => {
    if (!showApprovalActions) {
      return null;
    }
    const pendingReason = resolvePendingToolReasonOnly(effectivePendingApproval);
    if (pendingReason) {
      return formatToolReasonText(pendingReason) ?? pendingReason;
    }
    if (approvalRequestText) {
      return approvalRequestText;
    }
    return null;
  }, [approvalRequestText, effectivePendingApproval, showApprovalActions]);
  const fallbackToolReasonText = useMemo(() => {
    const executions = conversation?.toolExecutions ?? [];
    if (executions.length === 0) {
      return null;
    }
    for (let index = executions.length - 1; index >= 0; index -= 1) {
      const execution = executions[index];
      if (!execution) continue;
      const reason = resolveToolReason(execution);
      if (!reason) continue;
      const trimmed = reason.trim();
      if (!trimmed) continue;
      if (trimmed.toLowerCase() === 'wrapping up') continue;
      const normalizedToolId = normalizeToolIdentifier(
        execution.toolId || execution.toolName || ''
      );
      const action =
        typeof (execution.arguments as Record<string, unknown> | undefined)?.action === 'string'
          ? String((execution.arguments as Record<string, unknown>).action).toLowerCase()
          : '';
      if (normalizedToolId === 'p1_system' && action === 'respond_to_user') {
        continue;
      }
      return formatToolReasonText(trimmed) ?? trimmed;
    }
    return null;
  }, [conversation?.toolExecutions]);

  const handleApprovePendingToolClick = useCallback(() => {
    suppressFillerAfterApproval();
    onApprovePendingTool?.();
  }, [onApprovePendingTool, suppressFillerAfterApproval]);

  const handleRejectPendingToolClick = useCallback(() => {
    if (isManualApproval) {
      suppressFillerAfterApproval();
    }
    onRejectPendingTool?.();
  }, [isManualApproval, onRejectPendingTool, suppressFillerAfterApproval]);

  // Track previous approval status to detect transitions
  const prevApprovalStatusRef = useRef<string | null>(null);

  // Clear dialogText and speech queue when approval completes (prevents flash of old content)
  // lastMessageRef preserves the text for display when dialogText is null
  useEffect(() => {
    const currentStatus = effectivePendingApproval?.status ?? null;
    const prevStatus = prevApprovalStatusRef.current;

    // If status changed from 'pending' to something else (approved/rejected/null)
    if (prevStatus === 'pending' && currentStatus !== 'pending') {
      if (clearDialogTimerRef.current) {
        clearTimeout(clearDialogTimerRef.current);
        clearDialogTimerRef.current = null;
      }
      setDialogText(null);
      setSpeechQueue([]);
      prevApprovalStatusRef.current = currentStatus;
      return;
    }

    prevApprovalStatusRef.current = currentStatus;
  }, [effectivePendingApproval?.status]);

  // Dialog text + italic flag computed together as a single source of truth.
  // Each text source is tagged as spoken (normal) or unspoken (italic).
  // The backend tags each event with `spoken: boolean` via reasoningTextSpoken.
  // During active tool execution, tool reasons take priority and render italic.
  // After execution, spoken content wins so stale tool reasons don't re-italicize.
  const storeReasoningText = storeState.reasoningText ?? null;
  const reasoningTextSpoken = storeState.reasoningTextSpoken;

  useEffect(() => {
    if (voiceAssistantResponse) {
      upsertAssistantMessage(voiceAssistantResponse);
    }
  }, [upsertAssistantMessage, voiceAssistantResponse]);

  // Persist reasoning text to the conversation store for the reasoning dialog.
  useEffect(() => {
    if (!storeReasoningText) return;
    upsertReasoningMessage(storeReasoningText, 'reasoning');
  }, [storeReasoningText, upsertReasoningMessage]);

  const { rawDialogText, isItalicDialogText } = (() => {
    // 1. Active speech — always normal
    if (avatarSpeakingText) return { rawDialogText: avatarSpeakingText, isItalicDialogText: false };
    // 2. Spoken content — beats approval prompts and thinking text.
    //    dialogText = speech queue text (set during TTS, cleared 2s after TTS stops).
    //    voiceAssistantResponse = last spoken text from backend (persists until user speaks).
    //    These sit above approval text so the spoken message stays visible while TTS plays.
    if (dialogText) return { rawDialogText: dialogText, isItalicDialogText: false };
    if (voiceAssistantResponse)
      return { rawDialogText: voiceAssistantResponse, isItalicDialogText: false };
    // 3. Approval prompt — normal (active UI prompt, shown after spoken text clears)
    if (pendingToolReasonText)
      return { rawDialogText: pendingToolReasonText, isItalicDialogText: false };
    // 4. Thinking text — italic (while tool is executing or recently completed)
    // Use 3-second linger to allow tool reasons to show briefly after completion
    const hasRecentToolActivity = isAnyToolActive || Date.now() - lastToolActivity < 3000;
    if (currentToolReason && hasRecentToolActivity)
      return { rawDialogText: currentToolReason, isItalicDialogText: true };
    if (storeReasoningText)
      return { rawDialogText: storeReasoningText, isItalicDialogText: !reasoningTextSpoken };
    if (fallbackToolReasonText)
      return { rawDialogText: fallbackToolReasonText, isItalicDialogText: true };
    // 5. Last spoken message — normal
    return { rawDialogText: lastMessageRef.current || '', isItalicDialogText: false };
  })();
  const displayDialogText = stripAllTTSFormatting(rawDialogText, userInfoForSubstitution);
  const [dialogHasOverflow, setDialogHasOverflow] = useState(false);
  const [dialogCanScrollUp, setDialogCanScrollUp] = useState(false);
  const [dialogCanScrollDown, setDialogCanScrollDown] = useState(false);

  const effectiveDialogText = displayDialogText || '';

  useEffect(() => {
    if (voiceAssistantResponse) {
      return;
    }
    if (!dialogText || isItalicDialogText) {
      return;
    }
    upsertAssistantMessage(dialogText);
  }, [dialogText, isItalicDialogText, upsertAssistantMessage, voiceAssistantResponse]);

  // Debug: trace dialog text state
  useEffect(() => {
    console.log('[VoiceChat] Dialog text state:', {
      speakingText: avatarSpeakingText?.slice(0, 50),
      dialogText: dialogText?.slice(0, 50),
      voiceAssistantResponse: voiceAssistantResponse?.slice(0, 50),
      storeReasoningText: storeReasoningText?.slice(0, 50),
      rawDialogText: rawDialogText?.slice(0, 50),
      effectiveDialogText: effectiveDialogText?.slice(0, 50),
    });
  }, [
    avatarSpeakingText,
    dialogText,
    voiceAssistantResponse,
    storeReasoningText,
    rawDialogText,
    effectiveDialogText,
  ]);

  const hasDialogText = effectiveDialogText.trim().length > 0;
  const shouldRenderDialog = hasDialogText;
  // Always allow dialog click to open reasoning; handler is optional but usually provided
  const dialogIsInteractive = true;

  // Measure overflow and reset scroll to top when content changes
  useEffect(() => {
    const node = dialogScrollRef.current;
    if (node) {
      node.scrollTop = 0;
    }
    const checkOverflow = () => {
      const current = dialogScrollRef.current;
      if (!current) return;
      const hasOverflow = current.scrollHeight - current.clientHeight > 1;
      setDialogHasOverflow(hasOverflow);
      setDialogCanScrollUp(current.scrollTop > 2);
      setDialogCanScrollDown(current.scrollTop + current.clientHeight < current.scrollHeight - 2);
    };
    checkOverflow();
    const timeout = setTimeout(checkOverflow, 50);
    return () => clearTimeout(timeout);
  }, [effectiveDialogText]);

  const handleDialogScroll = useCallback(() => {
    const node = dialogScrollRef.current;
    if (!node) return;
    setDialogCanScrollUp(node.scrollTop > 2);
    const hasOverflow = node.scrollHeight - node.clientHeight > 1;
    setDialogHasOverflow(hasOverflow);
    setDialogCanScrollDown(node.scrollTop + node.clientHeight < node.scrollHeight - 2);
  }, []);

  // Effective speaking state - either from avatar controller or TTS playback
  const effectivelySpeaking = isSpeaking || effectiveIsTTSPlaying;

  // Log when speaking state changes
  const prevEffectivelySpeakingRef = useRef(effectivelySpeaking);
  useEffect(() => {
    if (prevEffectivelySpeakingRef.current !== effectivelySpeaking) {
      console.log('[AvatarMode] effectivelySpeaking:', effectivelySpeaking, {
        isSpeaking,
        effectiveIsTTSPlaying,
      });
      prevEffectivelySpeakingRef.current = effectivelySpeaking;
    }
  }, [effectivelySpeaking, isSpeaking, effectiveIsTTSPlaying]);

  // Handle phase transitions based on state
  // Skip animation changes when tool execution animation is active (handled by useAvatarController)
  // Also skip during 'entering' phase to let entrance animation complete
  // NOTE: Using a ref to track phase to avoid effect re-triggering when we call setPhase
  const phaseRef = useRef(phase);
  useEffect(() => {
    phaseRef.current = phase;
  }, [phase]);

  useEffect(() => {
    if (!isLoaded) return;

    // Don't override during entrance animation - let it complete first
    if (phaseRef.current === 'entering') return;

    // Don't override animations when tool execution animation is active
    if (toolExecutionState.isActive) return;

    // NOTE: Wave animation is triggered by ${action:wave} marker in the intro phrase,
    // via the TTS animation timeline. No hardcoded greeting animation here.

    // Check if streamingText is actual content (not JSON system messages)
    const hasRealStreamingText =
      streamingText &&
      !streamingText.trim().startsWith('{') &&
      !streamingText.trim().startsWith('[');

    if (effectivelySpeaking) {
      if (phaseRef.current !== 'speaking') {
        setPhase('speaking');
      }
      if (currentAnimation !== 'idle') {
        setAnimation('idle');
      }
    } else if (hasRealStreamingText || isWaitingForResponse) {
      // Thinking animation when:
      // 1. We have actual streaming text from LLM
      // 2. User sent a message and we're waiting for response (not just session being "active")
      if (phaseRef.current !== 'thinking') {
        setPhase('thinking');
      }
      if (currentAnimation !== 'thinking') {
        setAnimation('thinking');
        setEmotion('thinking');
      }
    } else if ((effectiveIsRecording || effectiveIsProcessing) && !effectiveIsWakeWordListening) {
      // Recording or processing voice (STT) - stay in listening pose
      // But NOT in wake word mode - that stays in idle
      if (phaseRef.current !== 'listening') {
        setPhase('listening');
      }
      if (currentAnimation !== 'listening') {
        setAnimation('listening');
        setEmotion('neutral');
      }
    } else {
      // Idle state - includes wake word listening mode (recording for wake word but avatar stays idle)
      if (phaseRef.current !== 'idle') {
        setPhase('idle');
      }
      if (currentAnimation !== 'idle') {
        setAnimation('idle');
        setEmotion('neutral');
      }
    }
  }, [
    isLoaded,
    isWaitingForResponse,
    effectiveIsRecording,
    effectiveIsProcessing,
    effectiveIsWakeWordListening,
    streamingText,
    effectivelySpeaking,
    toolExecutionState.isActive,
    currentAnimation,
    setAnimation,
    setEmotion,
  ]);

  // Track if intro has been spoken for this mount
  const introSpokenRef = useRef(false);

  // Get a random intro phrase
  const getRandomIntroPhrase = useCallback(() => {
    const validPhrases = introductionPhrases.filter(p => typeof p === 'string' && p.trim());
    if (validPhrases.length === 0) {
      return null;
    }
    return validPhrases[Math.floor(Math.random() * validPhrases.length)]?.trim() || null;
  }, [introductionPhrases]);

  // NOTE: Intro phrases are pre-generated at agent creation time, not at component mount.

  // Entrance phase transition when avatar loads
  // Note: The wave/greeting animation is now triggered by the TTS response from the intro
  // phrase tool call below, which includes proper duration timing from ${action:wave} markers
  useEffect(() => {
    if (isLoaded && phase === 'entering') {
      // Transition to idle after entrance animation completes
      // The intro phrase will trigger greeting animation, then return to idle
      const timer = setTimeout(() => {
        setPhase('idle');
      }, 4000);

      return () => clearTimeout(timer);
    }
  }, [isLoaded, phase]);

  // Trigger intro phrase when avatar loads for a new session
  // Uses module-level Map to track across HMR and component remounts
  // Uses mountId to ensure each new dialog open gets a fresh intro opportunity
  // Only triggers if agent has configured intro phrases
  // Runs in both main window and overlay - uses force_file to ensure audio is generated
  useEffect(() => {
    const mountId = mountIdRef.current;
    const alreadyQueued = agentId ? wasIntroQueued(agentId, sessionId, mountId) : false;
    const skipIntro = Boolean(
      pendingWakeWordMessage || wakeWordMessageDispatched || skipIntroPhrase
    );

    const shouldWaitForHydration = Boolean(sessionId) && !conversationHydrated;

    // Debug: Log intro phrase conditions
    console.log('[AvatarMode] Intro phrase check:', {
      mountId,
      agentId,
      sessionId,
      isLoaded,
      conversationHydrated,
      hasExistingMessages,
      initialDialogContent: !!initialDialogContent,
      alreadyQueued,
      skipIntro,
      pendingWakeWordMessage: !!pendingWakeWordMessage,
      wakeWordMessageDispatched,
      skipIntroPhrase,
    });

    // Skip if: already queued, missing agent, avatar not loaded, has existing messages, or has restored content
    if (
      alreadyQueued ||
      !agentId ||
      !isLoaded ||
      shouldWaitForHydration ||
      hasExistingMessages ||
      initialDialogContent || // Skip greeting if we have restored content from previous session
      skipIntro
    ) {
      console.log('[AvatarMode] Intro phrase SKIPPED:', {
        reason: alreadyQueued
          ? 'alreadyQueued'
          : !agentId
            ? 'noAgentId'
            : !isLoaded
              ? 'notLoaded'
              : shouldWaitForHydration
                ? 'waitingForHydration'
                : hasExistingMessages
                  ? 'hasExistingMessages'
                  : initialDialogContent
                    ? 'hasInitialDialogContent'
                    : 'skipIntro',
      });
      return;
    }

    // Only play intro if agent has configured intro phrases
    const phrase = getRandomIntroPhrase();
    if (!phrase) {
      console.log('[AvatarMode] Intro phrase SKIPPED: no intro phrases configured on agent');
      return;
    }

    console.log('[AvatarMode] Intro phrase TRIGGERED');

    introSpokenRef.current = true;
    trackIntroQueued(agentId, sessionId, mountId);

    // Call avatar tool directly to speak the intro - this handles variable substitution
    // and TTS generation on the backend, bypassing the speech queue
    // Show text immediately (with frontend stripping) while TTS generates on backend
    const immediateDisplayText = stripAllTTSFormatting(phrase, userInfoForSubstitution);
    updateDialogText(immediateDisplayText);
    setIsPlayingIntro(true);
    void (async () => {
      try {
        const result = await executeTool({
          toolName: 'p1_avatar',
          args: {
            action: 'speak',
            text: phrase,
            use_cached: true, // Use cached audio if available
            force_file: true, // Force file-based TTS since this is UI-initiated (not from provider stream)
          },
          x_aglit_ai_tool_reason: 'UI: Speak intro phrase',
          agentId,
          sessionId: resolvedSessionId ?? undefined,
        });

        if (result.success) {
          const data = result.data as
            | {
                audioPath?: string;
                streamed?: boolean;
                animations?: TTSAnimation[];
                text?: string;
              }
            | undefined;

          // Debug: log full result structure to trace animation data
          console.log('[AvatarMode] Intro tool result:', {
            success: result.success,
            hasData: !!data,
            dataKeys: data ? Object.keys(data) : [],
            animations: data?.animations,
            animationsLength: data?.animations?.length,
            text: data?.text?.slice(0, 50),
            audioPath: data?.audioPath,
            rawResult: result,
          });

          // Update dialog with processed text (variables substituted)
          if (data?.text) {
            updateDialogText(data.text);
          }

          // Schedule animations from TTS markers (e.g., ${action:wave})
          // Uses deduped scheduler to prevent double-triggering
          if (data?.animations && data.animations.length > 0) {
            console.log('[AvatarMode] Scheduling intro animations:', data.animations);
            for (const anim of data.animations) {
              scheduleAnimationDeduped(
                anim.name,
                anim.time * 1000,
                anim.duration ? anim.duration * 1000 : undefined,
                anim.loop
              );
            }
          }

          // Play audio if not streamed via WebSocket
          const audioPath = data?.audioPath;
          if (audioPath && audioPath !== 'streamed' && !data?.streamed) {
            console.log('[AvatarMode] Playing intro audio from file');
            await onPlayTTSRef.current?.(audioPath);
          }
        } else {
          console.error('[AvatarMode] Intro TTS failed:', result.error);
        }
      } catch (err) {
        console.error('[AvatarMode] Intro error:', err);
      } finally {
        // Don't clear isPlayingIntro here - it gets cleared when TTS playback finishes
      }
    })();
  }, [
    isLoaded,
    hasExistingMessages,
    introductionPhrases,
    getRandomIntroPhrase,
    agentId,
    sessionId,
    resolvedSessionId,
    initialDialogContent,
    updateDialogText,
    scheduleAnimationDeduped,
    pendingWakeWordMessage,
    wakeWordMessageDispatched,
    skipIntroPhrase,
    userInfoForSubstitution,
    conversationHydrated,
  ]);

  // Queue quick acknowledgment when loading starts (user submitted text)
  // This provides immediate audio feedback while waiting for LLM response
  // Initialize with current effectiveIsLoading to avoid false transition detection on mount
  const wasLoadingRef = useRef(effectiveIsLoading);
  useEffect(() => {
    // Skip client-side filler in server-loop mode - server handles fillers
    if (disableSpeechQueue) {
      wasLoadingRef.current = effectiveIsLoading;
      return;
    }
    // Only trigger on transition from not-loading to loading
    if (effectiveIsLoading && !wasLoadingRef.current && !isPlayingIntro && !effectiveIsTTSPlaying) {
      const fillerKey =
        normalizeUserQueueText(effectiveLastUserMessage ?? '') ||
        normalizeUserQueueText(effectiveVoiceTranscription ?? '') ||
        'loading';
      const now = Date.now();
      if (fillerKey === lastFillerKeyRef.current && now - lastFillerQueuedAtRef.current < 10000) {
        wasLoadingRef.current = effectiveIsLoading;
        return;
      }
      // User just sent a message - mark as waiting for response
      voiceDebugLog('Filler trigger (normal mode):', {
        effectiveIsLoading,
        isPlayingIntro,
        effectiveIsTTSPlaying,
      });
      setIsWaitingForResponse(true);
      const suppressionActive = fillerSuppressionUntilRef.current > Date.now();
      if (suppressionActive) {
        // Reset so future turns get fillers again
        fillerSuppressionUntilRef.current = 0;
      } else if (fillerPhrases.length > 0) {
        // Use agent's configured filler phrases
        const ack = fillerPhrases[Math.floor(Math.random() * fillerPhrases.length)];
        queueSpeech(ack, 'ack');
        lastFillerKeyRef.current = fillerKey;
        lastFillerQueuedAtRef.current = now;
      }
    }
    wasLoadingRef.current = effectiveIsLoading;
  }, [
    effectiveIsLoading,
    isPlayingIntro,
    effectiveIsTTSPlaying,
    queueSpeech,
    disableSpeechQueue,
    fillerPhrases,
    effectiveLastUserMessage,
    effectiveVoiceTranscription,
  ]);

  // Server loop mode filler trigger - fires when user message is added to queue
  // In server loop mode, isLoading may not toggle since session is invoked server-side
  // NOTE: Server loop mode filler phrases are now handled server-side in voice-websocket-service.ts
  // The server sends filler text via 'llm_chunk' and speaks it via TTS streaming.
  // We only need to set isWaitingForResponse here for the thinking animation.
  const prevUserMessageCountRef = useRef(0);
  useEffect(() => {
    // Only trigger in server loop mode when user message count increases
    if (!disableSpeechQueue) return; // Only for server loop mode
    const currentCount = userMessageQueue.length;
    if (
      currentCount > prevUserMessageCountRef.current &&
      !isPlayingIntro &&
      !effectiveIsTTSPlaying
    ) {
      // New user message - set waiting for response to show thinking animation
      // Filler text and TTS are handled server-side (voice-websocket-service.ts)
      voiceDebugLog('Server loop mode: setting isWaitingForResponse:', {
        msgCount: currentCount,
        isPlayingIntro,
        effectiveIsTTSPlaying,
      });
      setIsWaitingForResponse(true);
    }
    prevUserMessageCountRef.current = currentCount;
  }, [userMessageQueue.length, disableSpeechQueue, isPlayingIntro, effectiveIsTTSPlaying]);

  // Queued message filler - triggered when user sends a follow-up during active response
  // This provides acknowledgment that the message was received and will be addressed
  // We add a 2-second delay to let the window fully open before speaking
  useEffect(() => {
    if (!pendingQueuedMessageFiller || !resolvedSessionId) return;
    if (disableSpeechQueue) {
      clearQueuedMessageFiller(resolvedSessionId);
      return;
    }

    console.log('[VoiceChatContainer] Scheduling queued-message filler:', {
      sessionId: resolvedSessionId,
      text: pendingQueuedMessageFiller.slice(0, 120),
    });
    const timeoutId = setTimeout(() => {
      const fillerKey = normalizeUserQueueText(pendingQueuedMessageFiller);
      const now = Date.now();
      if (fillerKey && fillerKey === lastFillerKeyRef.current) {
        if (now - lastFillerQueuedAtRef.current < 10000) {
          return;
        }
      }
      // Queue the filler speech with 'ack' priority
      console.log('[VoiceChatContainer] Queueing queued-message filler now');
      queueSpeech(pendingQueuedMessageFiller, 'ack');
      lastFillerKeyRef.current = fillerKey || pendingQueuedMessageFiller.trim().toLowerCase();
      lastFillerQueuedAtRef.current = now;
    }, 2000);

    // Clear the trigger immediately (we've captured the filler text)
    clearQueuedMessageFiller(resolvedSessionId);

    return () => clearTimeout(timeoutId);
  }, [pendingQueuedMessageFiller, resolvedSessionId, queueSpeech, clearQueuedMessageFiller]);

  // Clear isWaitingForResponse when we get streaming text, loading ends, or TTS starts
  // This ensures thinking animation stops when response arrives
  useEffect(() => {
    // Got streaming text - we have our response
    const hasRealStreamingText =
      streamingText &&
      !streamingText.trim().startsWith('{') &&
      !streamingText.trim().startsWith('[');
    if (hasRealStreamingText && isWaitingForResponse) {
      voiceDebugLog('Clearing isWaitingForResponse: got streaming text');
      setIsWaitingForResponse(false);
    }
    // Loading ended - response complete
    if (!effectiveIsLoading && isWaitingForResponse) {
      voiceDebugLog('Clearing isWaitingForResponse: loading ended');
      setIsWaitingForResponse(false);
    }
    // TTS started playing - response is being spoken (important for voice-only responses)
    if (effectiveIsTTSPlaying && isWaitingForResponse) {
      voiceDebugLog('Clearing isWaitingForResponse: TTS started');
      setIsWaitingForResponse(false);
    }
    // Approval prompt appeared - agent is waiting for user, not processing
    if (showApprovalActions && isWaitingForResponse) {
      voiceDebugLog('Clearing isWaitingForResponse: approval prompt shown');
      setIsWaitingForResponse(false);
    }
  }, [
    streamingText,
    effectiveIsLoading,
    effectiveIsTTSPlaying,
    isWaitingForResponse,
    showApprovalActions,
  ]);

  // NOTE: Tool reason TTS is now handled server-side in voice-websocket-service.ts
  // The server queues tool reasons with 'tool_reason' priority before tool execution.
  // See: voice-websocket-service.ts tool_start handler and queueSpeech/processSpeechQueue

  // =========== SENTENCE-BOUNDARY TTS (OpenAI-style streaming) ===========
  // Queue complete sentences for TTS as they stream in, don't wait for full response
  // This dramatically reduces perceived latency - first TTS starts after ~first sentence
  // SKIP when voice server loop handles streaming TTS via websocket
  const sentenceBufferRef = useRef('');
  const lastProcessedLengthRef = useRef(0);

  useEffect(() => {
    // Skip when voice server loop handles streaming TTS via websocket
    if (disableSpeechQueue) return;
    const text = streamingText?.trim() ?? '';
    // Skip JSON system messages
    if (text.startsWith('{') || text.startsWith('[')) return;

    // Get only the new text since last processing
    const newText = text.slice(lastProcessedLengthRef.current);
    if (!newText) return;

    lastProcessedLengthRef.current = text.length;
    const buffer = sentenceBufferRef.current + newText;

    // Check for sentence boundary (supports English and CJK punctuation)
    // English: . ! ?
    // Chinese/Japanese: 。！？
    // Korean also uses 。but often uses Western punctuation
    const sentenceMatch = buffer.match(/^(.*?[.!?。！？])(\s*)(.*)/s);
    if (sentenceMatch) {
      const [, sentence, , remaining] = sentenceMatch;
      const cleanSentence = sentence.trim();
      if (cleanSentence && cleanSentence.length > 2) {
        queueSpeech(cleanSentence, 'thought');
      }
      sentenceBufferRef.current = remaining || '';
    } else if (buffer.split(/\s+/).length > 15) {
      // Fallback: chunk at word boundary after 15 words to avoid very long waits
      const words = buffer.split(/\s+/);
      const chunk = words.slice(0, 12).join(' ');
      if (chunk.trim()) {
        queueSpeech(chunk, 'thought');
      }
      sentenceBufferRef.current = words.slice(12).join(' ');
    } else {
      sentenceBufferRef.current = buffer;
    }
  }, [streamingText, queueSpeech, disableSpeechQueue]);

  // Flush remaining buffer when streaming stops (response complete)
  const wasStreamingRef = useRef(false);
  useEffect(() => {
    // Skip when voice server loop handles streaming TTS via websocket
    if (disableSpeechQueue) return;
    const isStreaming = Boolean(streamingText?.trim());
    if (wasStreamingRef.current && !isStreaming) {
      // Streaming just stopped - flush any remaining text
      const remaining = sentenceBufferRef.current.trim();
      if (remaining && !remaining.startsWith('{') && !remaining.startsWith('[')) {
        queueSpeech(remaining, 'thought');
      }
      sentenceBufferRef.current = '';
      lastProcessedLengthRef.current = 0;
    }
    wasStreamingRef.current = isStreaming;
  }, [streamingText, queueSpeech, disableSpeechQueue]);

  // Reasoning TTS is now handled server-side in voice-websocket-service.ts.
  // When speakReasoningEnabled is true, the backend queues TTS for reasoning text
  // and tags events with spoken:true so the frontend can derive italic state.

  // =========== BARGE-IN SUPPORT ===========
  // Barge-in is now handled server-side via the voice intent handler.
  // The server validates that the user's speech is a real command (not noise/echo)
  // before sending an 'interrupt' event. This prevents false positives from:
  // - Background noise
  // - TTS audio bleeding into the mic
  // - Ambient sounds that exceed the old 0.05 threshold
  //
  // The client receives 'interrupt' events from useAudioRecorder and handles them
  // in the onEvent callback. See ChatDialog's voiceRecorderOptions.onEvent.

  // =========== USER MESSAGE QUEUE MANAGEMENT ===========
  // Add user messages to the queue, with HMR-safe deduplication.
  // We check both refs AND the current queue to prevent duplicates on HMR remount.
  const lastQueuedTextRef = useRef<string | null>(null);
  const lastQueuedAtRef = useRef(0);

  // Helper to add message if not already in queue (HMR-safe)
  const addToQueueIfNew = useCallback((text: string) => {
    if (!text) return;
    const normalized = normalizeUserQueueText(text);
    if (!normalized) return;
    // Skip if this exact text was just queued (ref check for rapid updates)
    if (normalized === lastQueuedTextRef.current && Date.now() - lastQueuedAtRef.current < 2000) {
      return;
    }

    setUserMessageQueue(prev => {
      // Also check if text is already in queue (HMR safety)
      if (prev.some(msg => normalizeUserQueueText(msg.text) === normalized)) return prev;

      lastQueuedTextRef.current = normalized;
      lastQueuedAtRef.current = Date.now();
      return [
        ...prev,
        {
          id: crypto.randomUUID(),
          text,
          timestamp: Date.now(),
          fading: false,
        },
      ];
    });
  }, []);

  // Add lastUserMessage to queue
  useEffect(() => {
    const text = effectiveLastUserMessage?.trim();
    if (text) addToQueueIfNew(text);
  }, [effectiveLastUserMessage, addToQueueIfNew]);

  // Add voice transcriptions to queue
  useEffect(() => {
    const text = effectiveVoiceTranscription
      ? formatSpeakerTags(effectiveVoiceTranscription).trim()
      : '';
    if (text) {
      const normalized = normalizeUserQueueText(text);
      const lastUserNormalized = effectiveLastUserMessage
        ? normalizeUserQueueText(effectiveLastUserMessage)
        : '';
      if (normalized && normalized === lastUserNormalized) {
        return;
      }
    }
    if (text) addToQueueIfNew(text);
  }, [effectiveVoiceTranscription, effectiveLastUserMessage, addToQueueIfNew]);

  // Timer to manage message fading and removal
  useEffect(() => {
    if (userMessageQueue.length === 0) return;

    const interval = setInterval(() => {
      const now = Date.now();
      setUserMessageQueue(prev =>
        prev
          .map(msg => {
            const age = now - msg.timestamp;
            // Start fading after MESSAGE_DISPLAY_MS
            if (age >= MESSAGE_DISPLAY_MS && !msg.fading) {
              return { ...msg, fading: true };
            }
            return msg;
          })
          // Remove messages that have finished fading
          .filter(msg => {
            const age = now - msg.timestamp;
            return age < MESSAGE_DISPLAY_MS + MESSAGE_FADE_MS;
          })
      );
    }, 100);

    return () => clearInterval(interval);
  }, [userMessageQueue.length]);

  // Use the animation from the controller directly - it's set by setAnimation() calls
  // This includes entrance animations (walking, greeting), tool execution animations, and phase-based animations
  const resolvedAnimation = currentAnimation;

  // Get the VRM model path - use getAssetPath for correct scoping in remote mode
  const modelInfo = getAvatarModel(avatarModel);
  const rawPath = modelInfo?.path ?? AVATAR_MODELS[0].path;
  // Remove leading slash for getAssetPath (e.g., '/models/aglit.vrm' -> 'models/aglit.vrm')
  const modelPath = getAssetPath(rawPath.startsWith('/') ? rawPath.slice(1) : rawPath);

  // Stable callback for avatar load - prevents useEffect re-runs in VRMAvatar
  const handleAvatarLoad = useCallback(() => {
    setIsLoaded(true);
  }, []);

  return (
    <div
      ref={containerRef}
      className={`relative w-full h-full bg-gradient-to-b from-slate-800 to-slate-900 rounded-lg overflow-hidden ${
        compact ? '' : 'min-h-[300px] sm:min-h-[400px]'
      }`}
      style={{ flex: '1 1 auto' }}
    >
      {/* Avatar area - full size, camera handles centering */}
      <div className="absolute inset-0">
        {/* VRM Avatar Canvas */}
        <AvatarScene
          modelPath={modelPath}
          emotion={currentEmotion}
          animation={resolvedAnimation}
          isSpeaking={effectivelySpeaking}
          audioLevel={effectiveAudioLevel}
          sceneState={sceneState}
          sceneId={avatarScene}
          phonemeSchedule={effectivePhonemeSchedule}
          audioStartTime={effectiveAudioStartTime}
          onLoad={handleAvatarLoad}
          onProgress={setLoadingProgress}
          onAnimationComplete={wrappedOnAnimationComplete}
        />

        {/* Live streams moved to ChatDialog for consistent overlay across voice/text modes */}

        {/* Loading indicator - 0-100% progress bar */}
        {!isLoaded && (
          <div className="absolute inset-0 flex flex-col items-center justify-center bg-slate-900/95 gap-3">
            <div className="w-48 h-1.5 rounded-full bg-slate-700/50 overflow-hidden">
              <div
                className="h-full rounded-full transition-all duration-300 ease-out"
                style={{
                  width: `${loadingProgress}%`,
                  background: 'linear-gradient(90deg, #3b82f6, #2dd4bf)',
                }}
              />
            </div>
            <span className="text-slate-400 text-xs font-medium">
              {loadingProgress > 0 ? `${loadingProgress}%` : 'Loading...'}
            </span>
          </div>
        )}

        {/* User messages - queue of messages that fade away (right side) */}
        {/* z-20 ensures messages appear above live stream previews */}
        {(userMessageQueue.length > 0 || hasMultipleSpeakers(effectiveSpeakerSegments)) && (
          <div className="absolute right-3 top-3 max-w-[320px] max-h-[250px] overflow-y-auto pointer-events-none space-y-2 z-20 scrollbar-thin scrollbar-thumb-slate-600 scrollbar-track-transparent">
            {hasMultipleSpeakers(effectiveSpeakerSegments)
              ? // Multiple speakers detected - show each with User 1, User 2 labels
                effectiveSpeakerSegments.map((segment, index) => {
                  const color = getSpeakerColor(segment.speaker);
                  return (
                    <div
                      key={`${segment.speaker}-${index}`}
                      className={`bg-black/60 backdrop-blur-sm rounded-lg px-3 py-2 border ${color.border} animate-in fade-in slide-in-from-right-4 duration-300`}
                    >
                      <div className="flex items-start gap-2 justify-end">
                        <span className="text-white/90 text-sm leading-snug text-right break-words whitespace-normal">
                          {segment.text}
                        </span>
                        <span className={`${color.text} font-medium text-xs shrink-0`}>
                          {formatSpeakerLabel(segment.speaker)}
                        </span>
                      </div>
                    </div>
                  );
                })
              : // Queue of user messages with fade-out
                userMessageQueue.map(msg => (
                  <div
                    key={msg.id}
                    className={`bg-black/60 backdrop-blur-sm rounded-lg px-3 py-2 border border-slate-600/30 animate-in fade-in slide-in-from-right-4 duration-300 transition-opacity ${msg.fading ? 'opacity-0' : 'opacity-100'}`}
                    style={{ transitionDuration: `${MESSAGE_FADE_MS}ms` }}
                  >
                    <div className="flex items-start gap-2">
                      <span className="text-blue-400 font-medium text-xs shrink-0">You:</span>
                      <span className="text-white/90 text-sm leading-snug break-words whitespace-normal">
                        {msg.text}
                      </span>
                    </div>
                  </div>
                ))}
          </div>
        )}

        {/* Voice error display - inside avatar area */}
        {effectiveVoiceError && (
          <div className="absolute bottom-4 left-1/2 transform -translate-x-1/2 max-w-md z-10">
            <div className="flex items-center gap-2 bg-red-500/20 text-red-400 px-4 py-2 rounded-lg text-sm border border-red-500/30 backdrop-blur-sm">
              <svg
                className="w-4 h-4 flex-shrink-0"
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z"
                />
              </svg>
              {effectiveVoiceError}
            </div>
          </div>
        )}
      </div>

      {/* Bottom UI panel - absolute positioned at bottom */}
      {(showFollowUpList || shouldRenderDialog || showApprovalActions) && (
        <div className="absolute bottom-0 left-0 right-0 z-30 pointer-events-none animate-in fade-in slide-in-from-bottom-4 duration-300">
          {/* Game-style choices panel - right side, above dialog */}
          {showFollowUpList && (
            <div className="mx-2 mb-2 flex justify-end">
              <div className="pointer-events-auto flex flex-col gap-1 w-44 shrink-0">
                {(() => {
                  const startIdx = choicePage * CHOICES_PER_PAGE;
                  const pageItems = trimmedFollowUps.slice(startIdx, startIdx + CHOICES_PER_PAGE);
                  const totalPages = Math.ceil(trimmedFollowUps.length / CHOICES_PER_PAGE);
                  const hasMultiplePages = totalPages > 1;
                  return (
                    <div className="relative">
                      {/* Left floating arrow */}
                      {hasMultiplePages && choicePage > 0 && (
                        <button
                          type="button"
                          onClick={() => setChoicePage(p => p - 1)}
                          className="absolute -left-7 top-1/2 -translate-y-1/2 w-5 h-10 rounded-l-md bg-slate-800/70 hover:bg-slate-700/90 flex items-center justify-center border-l border-y border-slate-600/40 transition-colors"
                        >
                          <ChevronLeft className="w-4 h-4 text-slate-400" />
                        </button>
                      )}

                      {/* Choice buttons */}
                      <div className="flex flex-col gap-1.5">
                        {pageItems.map((phrase, index) => (
                          <button
                            key={`${phrase}-${index}`}
                            type="button"
                            onClick={() =>
                              resolvedSessionId && triggerSuggestion(resolvedSessionId, phrase)
                            }
                            className="relative w-full rounded-lg p-[2px] hover:scale-[1.02] active:scale-[0.98] transition-transform"
                            style={{ background: 'linear-gradient(135deg, #06b6d4, #0891b2)' }}
                            title={phrase}
                          >
                            <div className="bg-slate-900/90 backdrop-blur-sm rounded-md px-4 py-2 text-left text-sm font-medium text-cyan-200 whitespace-normal break-words">
                              {startIdx + index + 1}. {phrase}
                            </div>
                          </button>
                        ))}
                      </div>

                      {/* Right floating arrow */}
                      {hasMultiplePages && choicePage < totalPages - 1 && (
                        <button
                          type="button"
                          onClick={() => setChoicePage(p => p + 1)}
                          className="absolute -right-7 top-1/2 -translate-y-1/2 w-5 h-10 rounded-r-md bg-slate-800/70 hover:bg-slate-700/90 flex items-center justify-center border-r border-y border-slate-600/40 transition-colors"
                        >
                          <ChevronRight className="w-4 h-4 text-slate-400" />
                        </button>
                      )}

                      {/* Page indicator dots */}
                      {hasMultiplePages && (
                        <div className="flex justify-center gap-2 mt-2">
                          {Array.from({ length: totalPages }).map((_, i) => (
                            <button
                              key={i}
                              type="button"
                              onClick={() => setChoicePage(i)}
                              className={`w-2.5 h-2.5 rounded-full transition-all ${
                                i === choicePage
                                  ? 'bg-cyan-400 scale-110 ring-2 ring-cyan-400/50'
                                  : 'bg-slate-500 hover:bg-slate-400'
                              }`}
                            />
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })()}
              </div>
            </div>
          )}
          {/* Approval buttons - stacked vertically above dialog, right-aligned */}
          {showApprovalActions && (
            <div className="mx-2 mb-2 flex justify-end pointer-events-auto">
              <div className="flex flex-col gap-1.5 w-28">
                <button
                  type="button"
                  onClick={handleApprovePendingToolClick}
                  disabled={effectiveIsApproving || effectiveIsRejecting}
                  className="relative w-full rounded-lg p-[2px] hover:scale-[1.02] active:scale-[0.98] transition-transform disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:scale-100"
                  style={{ background: 'linear-gradient(135deg, #3b82f6, #1e40af)' }}
                >
                  <div className="bg-slate-900/90 backdrop-blur-sm rounded-md px-3 py-1.5 text-center text-xs font-semibold text-white/95">
                    {effectiveIsApproving ? '...' : approvalPrimaryLabel}
                  </div>
                </button>
                <button
                  type="button"
                  onClick={handleRejectPendingToolClick}
                  disabled={effectiveIsApproving || effectiveIsRejecting}
                  className="relative w-full rounded-lg p-[2px] hover:scale-[1.02] active:scale-[0.98] transition-transform disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:scale-100"
                  style={{ background: 'linear-gradient(135deg, #3b82f6, #1e40af)' }}
                >
                  <div className="bg-slate-900/90 backdrop-blur-sm rounded-md px-3 py-1.5 text-center text-xs font-semibold text-white/95">
                    {effectiveIsRejecting ? '...' : approvalSecondaryLabel}
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => onViewApprovalDetails?.()}
                  disabled={!onViewApprovalDetails}
                  className="relative w-full rounded-lg p-[2px] hover:scale-[1.02] active:scale-[0.98] transition-transform disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:scale-100"
                  style={{ background: 'linear-gradient(135deg, #3b82f6, #1e40af)' }}
                >
                  <div className="bg-slate-900/90 backdrop-blur-sm rounded-md px-3 py-1.5 text-center text-xs font-semibold text-white/95">
                    Details
                  </div>
                </button>
              </div>
            </div>
          )}
          {/* Dialog box - full width at bottom */}
          <div className="mx-2 mb-2">
            {shouldRenderDialog && (
              <div className="pointer-events-auto">
                {/* Outer frame border - clickable when pending approval */}
                <div
                  className={`relative rounded-lg p-[2px] ${
                    dialogIsInteractive ? 'cursor-pointer hover:opacity-90 transition-opacity' : ''
                  }`}
                  style={{
                    background: 'linear-gradient(135deg, #3b82f6, #1e40af, #3b82f6)',
                  }}
                  onClick={
                    dialogIsInteractive
                      ? () => resolvedSessionId && setShowReasoningDialog(resolvedSessionId, true)
                      : undefined
                  }
                  role={dialogIsInteractive ? 'button' : undefined}
                  tabIndex={dialogIsInteractive ? 0 : undefined}
                  onKeyDown={
                    dialogIsInteractive
                      ? e => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            if (resolvedSessionId) {
                              setShowReasoningDialog(resolvedSessionId, true);
                            }
                          }
                        }
                      : undefined
                  }
                >
                  {/* Inner dialog box */}
                  <div className="bg-slate-900/95 backdrop-blur-sm rounded-md px-5 py-3 relative">
                    {/* Speaker name tag */}
                    <div className="absolute -top-3 left-4">
                      <div
                        className="px-3 py-1 rounded text-xs font-semibold text-white"
                        style={{
                          background: 'linear-gradient(135deg, #3b82f6, #1e40af)',
                          boxShadow: '0 2px 8px rgba(59, 130, 246, 0.4)',
                        }}
                      >
                        {agentName}
                      </div>
                    </div>
                    {/* Dialog text - assistant response only */}
                    <div
                      ref={dialogScrollRef}
                      className={`text-white/95 text-sm leading-relaxed h-[68px] overflow-y-auto pr-1`}
                      onScroll={handleDialogScroll}
                    >
                      <MarkdownRenderer
                        content={effectiveDialogText}
                        className={`prose prose-invert prose-sm max-w-none ${isItalicDialogText ? 'italic text-white/70' : 'text-white/95'}`}
                        enableBreaks
                      />
                    </div>
                    {dialogHasOverflow && dialogCanScrollUp ? (
                      <div className="pointer-events-none absolute top-2 right-2">
                        <div className="w-0 h-0 border-l-[5px] border-r-[5px] border-b-[7px] border-l-transparent border-r-transparent border-b-slate-200/90 drop-shadow-md animate-pulse" />
                      </div>
                    ) : null}
                    {dialogHasOverflow && dialogCanScrollDown ? (
                      <div className="pointer-events-none absolute bottom-2 right-2">
                        <div className="w-0 h-0 border-l-[5px] border-r-[5px] border-t-[7px] border-l-transparent border-r-transparent border-t-slate-200/90 drop-shadow-md animate-pulse" />
                      </div>
                    ) : null}
                    {/* Corner decorations */}
                    <div className="absolute top-1 left-1 w-2 h-2 border-l-2 border-t-2 border-blue-500/50 rounded-tl" />
                    <div className="absolute top-1 right-1 w-2 h-2 border-r-2 border-t-2 border-blue-500/50 rounded-tr" />
                    <div className="absolute bottom-1 left-1 w-2 h-2 border-l-2 border-b-2 border-blue-500/50 rounded-bl" />
                    <div className="absolute bottom-1 right-1 w-2 h-2 border-r-2 border-b-2 border-blue-500/50 rounded-br" />
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
});

export default VoiceChatContainer;

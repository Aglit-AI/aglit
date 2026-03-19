import { getApiBaseUrl } from '@/config/api';
import type { SpeakerSegment } from '@/hooks/useAudioRecorder';
import { useAuth } from '@/hooks/useAuth';
import { executeTool } from '@/hooks/useToolsAPI';
import { useTypedTranslation } from '@/i18n';
import { useAgentStore } from '@/stores/agentStore';
import { useProviderSettingsStore } from '@/stores/providerSettingsStore';
import { useSessionConversationStore } from '@/stores/sessionConversationStore';
import { useSessionStreamingStore } from '@/stores/sessionStreamingStore';
import { useVoiceServiceStore } from '@/stores/voiceServiceStore';
import {
  type TTSPhoneme,
  getApprovalHandlers,
  useApprovalHandlers,
  useTTSPlayer,
  useVoiceSession,
  useVoiceSessionStore,
} from '@/stores/voiceSessionStore';
import { getAssetPath } from '@/utils/assets';

import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { ROOT_AGENT_FILLER_PHRASES } from '@aglit-ai/default-workspace/agents/root-agent';
import {
  AVATAR_MODELS,
  DEFAULT_NEW_AGENT_AVATAR_ID,
  ROOT_AGENT_AVATAR_ID,
  type SessionPausedAction,
  type ToolExecutionRecord,
  getAvatarModel,
} from '@aglit-ai/types';

import { normalizeToolIdentifier } from '../toolIdentifiers';
import {
  resolvePendingApprovalRequest,
  resolvePendingToolReason,
  resolveToolReason,
} from '../utils/toolReason';
import { UserInfoForSubstitution, stripAllTTSFormatting } from '../utils/ttsTextUtils';
import { AvatarScene } from './AvatarScene';
import { BodyMimicCapture } from './BodyMimicCapture';
import { VoiceChatApprovalPanel } from './VoiceChatApprovalPanel';
import { VoiceChatDialogPanel } from './VoiceChatDialogPanel';
import { VoiceChatFollowUpPanel } from './VoiceChatFollowUpPanel';
import { type AvatarAnimation, useAvatarController } from './useAvatarController';
import { getAgentFillerPhrase } from './useSpeechQueue';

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

const isOverlayWindow = (): boolean =>
  typeof window !== 'undefined' &&
  ((window as { __AGLIT_WINDOW_ROLE__?: string }).__AGLIT_WINDOW_ROLE__ === 'session-overlay' ||
    Boolean((window as { avatarOverlayAPI?: unknown }).avatarOverlayAPI));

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

function canonicalizeUserQueueText(text: string): string {
  return normalizeUserQueueText(text)
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function isNearDuplicateUserQueueText(a: string, b: string): boolean {
  const normalizedA = canonicalizeUserQueueText(a);
  const normalizedB = canonicalizeUserQueueText(b);
  if (!normalizedA || !normalizedB) {
    return false;
  }
  if (normalizedA === normalizedB) {
    return true;
  }

  const shorterLength = Math.min(normalizedA.length, normalizedB.length);
  const longerLength = Math.max(normalizedA.length, normalizedB.length);
  const lengthRatio = shorterLength / Math.max(longerLength, 1);
  if (
    lengthRatio >= 0.75 &&
    (normalizedA.startsWith(normalizedB) || normalizedB.startsWith(normalizedA))
  ) {
    return true;
  }

  const tokensA = Array.from(new Set(normalizedA.split(' ').filter(token => token.length > 1)));
  const tokensB = Array.from(new Set(normalizedB.split(' ').filter(token => token.length > 1)));
  if (tokensA.length === 0 || tokensB.length === 0) {
    return false;
  }

  let sharedTokenCount = 0;
  const tokenSetB = new Set(tokensB);
  for (const token of tokensA) {
    if (tokenSetB.has(token)) {
      sharedTokenCount += 1;
    }
  }

  const overlapRatio = sharedTokenCount / Math.max(Math.min(tokensA.length, tokensB.length), 1);
  return overlapRatio >= 0.8;
}

function normalizeSessionId(value?: string | null): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  const normalized = trimmed.toLowerCase();
  if (!trimmed || normalized === 'hidden' || normalized === 'wake-word-summon-listener') {
    return null;
  }
  return trimmed;
}

function normalizeDialogTimestamp(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  if (value instanceof Date) {
    const timestamp = value.getTime();
    return Number.isFinite(timestamp) ? timestamp : 0;
  }
  if (typeof value === 'string') {
    const numeric = Number(value);
    if (Number.isFinite(numeric)) {
      return numeric;
    }
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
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
    fillerPhrases?: string[];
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
  // Voice UI should be keyed by the actual chat session ID. Some flows (notably prewarm/adopt)
  // can temporarily pass null/"hidden" even though the voice service already knows the active
  // session. Falling back here prevents the dialog from rendering blank under the '' key.
  const voiceServiceActiveSessionId = useVoiceServiceStore(state => state.activeSessionId);
  const resolvedSessionId =
    normalizeSessionId(sessionId) ?? normalizeSessionId(voiceServiceActiveSessionId) ?? null;
  const storeState = useVoiceSession(resolvedSessionId ?? '');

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
  const fillerPhrases = useMemo(() => {
    const configured = Array.isArray(agent?.fillerPhrases)
      ? agent.fillerPhrases.filter((value): value is string => typeof value === 'string')
      : [];
    return configured.length > 0 ? configured : ROOT_AGENT_FILLER_PHRASES;
  }, [agent?.fillerPhrases]);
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

  // Read only the active session from the shared conversation store.
  const conversation = useSessionConversationStore(state =>
    resolvedSessionId ? (state.conversations[resolvedSessionId] ?? null) : null
  );
  const hasExistingMessages = useMemo(() => {
    const messages = conversation?.messages ?? [];
    for (const message of messages) {
      if (!message) {
        continue;
      }
      const content = typeof message.content === 'string' ? message.content.trim() : '';
      if (!content) {
        continue;
      }
      if (message.role === 'user') {
        return true;
      }
      if (message.role !== 'assistant') {
        continue;
      }
      const metadata = message.metadata as
        | {
            isReasoning?: boolean;
            fromVoiceReasoning?: boolean;
            fromVoiceToolReason?: boolean;
            providerEventType?: string;
            messageType?: string;
          }
        | undefined;
      const isProviderError =
        metadata?.providerEventType === 'provider_error' ||
        metadata?.providerEventType === 'provider_quota_exceeded';
      if (message.hidden && !isProviderError) {
        continue;
      }
      if (metadata?.isReasoning || metadata?.fromVoiceReasoning || metadata?.fromVoiceToolReason) {
        continue;
      }
      const messageType =
        (typeof (message as { messageType?: unknown }).messageType === 'string'
          ? ((message as { messageType?: string }).messageType ?? '')
          : metadata?.messageType) || 'message';
      if (messageType !== 'message') {
        continue;
      }
      return true;
    }
    return false;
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

  // Debug: log when conversation hydrates
  useEffect(() => {
    console.log('[VoiceChat] Conversation state:', {
      sessionId: resolvedSessionId,
      hydrated: conversationHydrated,
      lastDialogContent: conversation?.sessionContext?.lastDialogContent?.slice(0, 50) ?? null,
      messageCount: conversation?.messages?.length ?? 0,
    });
  }, [
    resolvedSessionId,
    conversationHydrated,
    conversation?.sessionContext?.lastDialogContent,
    conversation?.messages?.length,
  ]);

  const playedSpeakAudioRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    playedSpeakAudioRef.current.clear();
  }, [resolvedSessionId]);

  // Play speak tool audio (non-UI) and push phoneme schedule to the store
  // Only run in main window - overlay window should not play TTS from tool executions
  // (the main window handles playback, overlay just shows the avatar)
  useEffect(() => {
    // Skip in overlay window to prevent duplicate audio playback
    if (isOverlayWindow()) return;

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
  const voiceServiceError = useVoiceServiceStore(state => state.error);
  const voiceServiceSessionId = voiceServiceActiveSessionId;
  const voiceServiceAgentId = useVoiceServiceStore(state => state.activeAgentId);
  const fallbackVoiceError =
    voiceServiceError &&
    (voiceServiceSessionId === resolvedSessionId || voiceServiceAgentId === agentId)
      ? voiceServiceError
      : null;
  const effectiveVoiceError = storeState.voiceError ?? fallbackVoiceError ?? null;

  // Session state from store
  const effectiveIsLoading = storeState.isLoading;
  const streamingHasPendingApproval = useSessionStreamingStore(state =>
    resolvedSessionId ? state.activeSessions[resolvedSessionId]?.hasPendingApproval : undefined
  );
  const streamingPausedAction = useSessionStreamingStore(state =>
    resolvedSessionId ? (state.activeSessions[resolvedSessionId]?.pausedAction ?? null) : null
  );

  // Approval state from store
  const pendingApprovalFromStore = storeState.pendingApproval ?? null;
  const effectiveIsApproving = storeState.isApproving;
  const effectiveIsRejecting = storeState.isRejecting;
  const [stickyPendingApproval, setStickyPendingApproval] = useState<SessionPausedAction | null>(
    null
  );
  const [dismissedApproval, setDismissedApproval] = useState<{ id: string; ts: number } | null>(
    null
  );
  const SUPPRESS_APPROVAL_MS = 3000;

  const normalizePausedAction = useCallback(
    (action: SessionPausedAction | null | undefined): SessionPausedAction | null => {
      if (!action) return null;
      const createdAt =
        action.createdAt instanceof Date ? action.createdAt : new Date(action.createdAt as any);
      const updatedAt =
        action.updatedAt instanceof Date
          ? action.updatedAt
          : action.updatedAt
            ? new Date(action.updatedAt as any)
            : undefined;
      return {
        ...action,
        createdAt: Number.isNaN(createdAt.getTime()) ? new Date() : createdAt,
        ...(updatedAt && !Number.isNaN(updatedAt.getTime()) ? { updatedAt } : {}),
      };
    },
    []
  );

  const conversationPausedAction = useMemo(
    () => normalizePausedAction(conversation?.pausedAction ?? null),
    [conversation?.pausedAction, normalizePausedAction]
  );
  const streamingPendingApproval = useMemo(
    () => normalizePausedAction(streamingPausedAction),
    [streamingPausedAction, normalizePausedAction]
  );
  const fallbackPendingApproval = useMemo(() => {
    const candidates = [conversationPausedAction, streamingPendingApproval].filter(
      (candidate): candidate is SessionPausedAction => Boolean(candidate)
    );
    if (dismissedApproval) {
      const cutoff = Date.now() - dismissedApproval.ts;
      if (cutoff < SUPPRESS_APPROVAL_MS) {
        const filtered = candidates.filter(candidate => candidate.id !== dismissedApproval.id);
        if (filtered.length === 0) {
          return null;
        }
        return filtered.sort((a, b) => {
          const aTime = (a.updatedAt ?? a.createdAt)?.getTime?.() ?? 0;
          const bTime = (b.updatedAt ?? b.createdAt)?.getTime?.() ?? 0;
          return bTime - aTime;
        })[0];
      }
    }
    if (candidates.length === 0) {
      return null;
    }
    return candidates.sort((a, b) => {
      const aTime = (a.updatedAt ?? a.createdAt)?.getTime?.() ?? 0;
      const bTime = (b.updatedAt ?? b.createdAt)?.getTime?.() ?? 0;
      return bTime - aTime;
    })[0];
  }, [conversationPausedAction, streamingPendingApproval]);

  const setPendingApproval = useVoiceSessionStore(state => state.setPendingApproval);

  useEffect(() => {
    if (!dismissedApproval) {
      return;
    }
    const elapsed = Date.now() - dismissedApproval.ts;
    if (elapsed >= SUPPRESS_APPROVAL_MS) {
      setDismissedApproval(null);
      return;
    }
    const timeoutId = setTimeout(() => {
      setDismissedApproval(null);
    }, SUPPRESS_APPROVAL_MS - elapsed);
    return () => clearTimeout(timeoutId);
  }, [dismissedApproval]);

  useEffect(() => {
    if (pendingApprovalFromStore) {
      setStickyPendingApproval(prev => {
        if (
          prev &&
          prev.id === pendingApprovalFromStore.id &&
          prev.status === pendingApprovalFromStore.status &&
          prev.type === pendingApprovalFromStore.type
        ) {
          return prev;
        }
        return pendingApprovalFromStore;
      });
      if (pendingApprovalFromStore.status !== 'pending') {
        const timeoutId = setTimeout(() => setStickyPendingApproval(null), 100);
        return () => clearTimeout(timeoutId);
      }
      return;
    }
    setStickyPendingApproval(null);
  }, [pendingApprovalFromStore]);

  const suppressApprovalId = dismissedApproval?.id ?? null;
  const effectivePendingApproval =
    (pendingApprovalFromStore && pendingApprovalFromStore.id !== suppressApprovalId
      ? pendingApprovalFromStore
      : null) ??
    (stickyPendingApproval && stickyPendingApproval.id !== suppressApprovalId
      ? stickyPendingApproval
      : null) ??
    (fallbackPendingApproval && fallbackPendingApproval.id !== suppressApprovalId
      ? fallbackPendingApproval
      : null);

  useEffect(() => {
    if (!resolvedSessionId) return;
    if (pendingApprovalFromStore || !fallbackPendingApproval) return;
    if (fallbackPendingApproval.status && fallbackPendingApproval.status !== 'pending') {
      return;
    }
    setPendingApproval(resolvedSessionId, fallbackPendingApproval);
  }, [fallbackPendingApproval, pendingApprovalFromStore, resolvedSessionId, setPendingApproval]);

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
  const [spokenDialogHold, setSpokenDialogHold] = useState<string | null>(null);
  const spokenDialogClearTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // When we receive `speak_text`, the server has dequeued text for TTS, but the client may not have
  // started playback yet (no `tts_start`). During this window, other dialog updates (like tool
  // approvals) can overwrite the spoken line, causing it to flash/disappear.
  const [spokenDialogPendingPlayback, setSpokenDialogPendingPlayback] = useState(false);
  const spokenDialogPendingTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastDialogDebugRef = useRef<{
    sessionId: string | null;
    text: string;
    kind: string | null;
  } | null>(null);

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
  const lastVoiceErrorRef = useRef<string | null>(null);
  const setLastDialogContent = useSessionConversationStore(state => state.setLastDialogContent);
  const updateDialogText = useCallback(
    (text: string) => {
      if (!resolvedSessionId) {
        return;
      }
      const trimmed = text?.trim();
      if (!trimmed) {
        return;
      }
      setLastDialogContent(resolvedSessionId, trimmed, {
        kind: 'spoken',
        updatedAt: Date.now(),
      });
    },
    [resolvedSessionId, setLastDialogContent]
  );

  const avatarController = useAvatarController(resolvedSessionId ?? undefined);
  const {
    currentEmotion,
    currentAnimation,
    currentAnimationLoop,
    isSpeaking,
    lookTarget,
    moveTarget,
    sceneState,
    mimicRequest,
    mimicFrameRef,
    updateMimicFrame,
    toolExecutionState,
    setAnimation,
    setAnimationWithLoop,
    setEmotion,
    requestMoveTo,
    clearMoveTarget,
    restoreSceneState,
    onAnimationComplete: baseOnAnimationComplete,
  } = avatarController;
  // Effective speaking state - either from avatar controller or TTS playback
  const effectivelySpeaking = isSpeaking || effectiveIsTTSPlaying;

  const currentAnimationRef = useRef(currentAnimation);
  useEffect(() => {
    currentAnimationRef.current = currentAnimation;
  }, [currentAnimation]);

  useEffect(() => {
    setSpokenDialogHold(null);
    setSpokenDialogPendingPlayback(false);
    if (spokenDialogClearTimeoutRef.current) {
      clearTimeout(spokenDialogClearTimeoutRef.current);
      spokenDialogClearTimeoutRef.current = null;
    }
    if (spokenDialogPendingTimeoutRef.current) {
      clearTimeout(spokenDialogPendingTimeoutRef.current);
      spokenDialogPendingTimeoutRef.current = null;
    }
  }, [resolvedSessionId]);

  // Expose the currently-rendered sessionId on window so the main process can route
  // avatar canvas captures to the correct window via webContents.executeJavaScript().
  useEffect(() => {
    (window as any).__AGLIT_ACTIVE_SESSION_ID__ = resolvedSessionId ?? null;
    return () => {
      // Only clear if we still own it (avoid clobbering another mounted instance).
      if ((window as any).__AGLIT_ACTIVE_SESSION_ID__ === (resolvedSessionId ?? null)) {
        (window as any).__AGLIT_ACTIVE_SESSION_ID__ = null;
      }
    };
  }, [resolvedSessionId]);

  useEffect(() => {
    if (!restoredDialogContent) {
      return;
    }
    if (conversation?.sessionContext?.lastDialogContent) {
      return;
    }
    updateDialogText(restoredDialogContent);
  }, [conversation?.sessionContext?.lastDialogContent, restoredDialogContent, updateDialogText]);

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

  useEffect(() => {
    if (!effectiveVoiceError) {
      lastVoiceErrorRef.current = null;
      return;
    }
    if (lastVoiceErrorRef.current === effectiveVoiceError) {
      return;
    }
    lastVoiceErrorRef.current = effectiveVoiceError;
    const message = `Error: ${effectiveVoiceError}`;
    updateDialogText(message);
    queueSpeech(message, 'tool');
  }, [effectiveVoiceError, queueSpeech, updateDialogText]);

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
        const loop = Boolean(isLoop);
        setAnimationWithLoop(animName as AvatarAnimation, loop);

        // If animation has a duration, return to idle after it. For looped actions this gives
        // us "loop for the remainder of the phrase" semantics from parseActionMarkers().
        if (durationMs) {
          setTimeout(() => {
            if (currentAnimationRef.current !== (animName as AvatarAnimation)) {
              return;
            }
            setAnimationWithLoop('idle', false);
          }, durationMs);
        }
      }, delayMs);

      return timer;
    },
    [setAnimationWithLoop]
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
    if (isOverlayWindow()) return;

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

  // Clear intro flag when TTS playback finishes.
  const wasTTSPlayingRef = useRef(false);
  useEffect(() => {
    if (effectiveIsTTSPlaying) {
      wasTTSPlayingRef.current = true;
      return;
    }
    if (wasTTSPlayingRef.current) {
      if (isPlayingIntro) {
        setIsPlayingIntro(false);
      }
      wasTTSPlayingRef.current = false;
    }
  }, [effectiveIsTTSPlaying, isPlayingIntro]);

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
  const handleApprovePendingToolClick = useCallback(() => {
    const approvalSessionId = effectivePendingApproval?.sessionId ?? resolvedSessionId ?? null;
    const handlersAvailable = approvalSessionId
      ? Boolean(getApprovalHandlers(approvalSessionId))
      : false;
    const shouldUseFallback = isOverlayWindow() || !handlersAvailable;
    const approvalAgentId = agentId ?? effectivePendingApproval?.agentId ?? null;
    suppressFillerAfterApproval();
    if (effectivePendingApproval?.id && resolvedSessionId) {
      setDismissedApproval({ id: effectivePendingApproval.id, ts: Date.now() });
      setPendingApproval(resolvedSessionId, null);
      setStickyPendingApproval(null);
    }
    if (!shouldUseFallback) {
      onApprovePendingTool?.();
      return;
    }
    if (!effectivePendingApproval || !approvalSessionId || !approvalAgentId) {
      return;
    }
    const manualActionId =
      effectivePendingApproval.type === 'manual'
        ? (effectivePendingApproval.manualActions?.[0]?.id ?? undefined)
        : undefined;
    void (async () => {
      try {
        const approveResult = await executeTool({
          toolName: 'p1_system',
          args: {
            action: 'approve',
            toolExecutionId: effectivePendingApproval.id,
            tool: effectivePendingApproval.tool,
            targetSessionId: approvalSessionId,
            ...(manualActionId ? { manualActionId } : {}),
          },
          agentId: approvalAgentId,
          x_aglit_ai_tool_reason: 'UI: Approve pending tool (voice fallback)',
        });
        if (!approveResult.success || approveResult.isError) {
          throw new Error(approveResult.error || 'Voice fallback approval failed');
        }
      } catch (error) {
        console.error('[VoiceChat] Fallback approve failed:', error);
        setDismissedApproval(null);
        setStickyPendingApproval(effectivePendingApproval);
        if (resolvedSessionId) {
          setPendingApproval(resolvedSessionId, effectivePendingApproval);
        }
      }
    })();
  }, [
    agentId,
    effectivePendingApproval?.id,
    effectivePendingApproval,
    onApprovePendingTool,
    resolvedSessionId,
    setPendingApproval,
    suppressFillerAfterApproval,
  ]);

  const handleRejectPendingToolClick = useCallback(() => {
    const approvalSessionId = effectivePendingApproval?.sessionId ?? resolvedSessionId ?? null;
    const handlersAvailable = approvalSessionId
      ? Boolean(getApprovalHandlers(approvalSessionId))
      : false;
    const shouldUseFallback = isOverlayWindow() || !handlersAvailable;
    const approvalAgentId = agentId ?? effectivePendingApproval?.agentId ?? null;
    if (isManualApproval) {
      suppressFillerAfterApproval();
    }
    if (effectivePendingApproval?.id && resolvedSessionId) {
      setDismissedApproval({ id: effectivePendingApproval.id, ts: Date.now() });
      setPendingApproval(resolvedSessionId, null);
      setStickyPendingApproval(null);
    }
    if (!shouldUseFallback) {
      onRejectPendingTool?.();
      return;
    }
    if (!effectivePendingApproval || !approvalSessionId || !approvalAgentId) {
      return;
    }
    const manualActionId =
      effectivePendingApproval.type === 'manual'
        ? (effectivePendingApproval.manualActions?.[1]?.id ??
          effectivePendingApproval.manualActions?.[0]?.id ??
          undefined)
        : undefined;
    void (async () => {
      try {
        const rejectResult = await executeTool({
          toolName: 'p1_system',
          args: {
            action: effectivePendingApproval.type === 'manual' ? 'approve' : 'reject',
            toolExecutionId: effectivePendingApproval.id,
            tool: effectivePendingApproval.tool,
            targetSessionId: approvalSessionId,
            ...(manualActionId ? { manualActionId } : {}),
            ...(effectivePendingApproval.type === 'manual'
              ? {}
              : { reason: 'User rejected in voice overlay' }),
          },
          agentId: approvalAgentId,
          x_aglit_ai_tool_reason:
            effectivePendingApproval.type === 'manual'
              ? 'UI: Resolve manual action (voice fallback)'
              : 'UI: Reject pending tool (voice fallback)',
        });
        if (!rejectResult.success || rejectResult.isError) {
          throw new Error(rejectResult.error || 'Voice fallback rejection failed');
        }
      } catch (error) {
        console.error('[VoiceChat] Fallback reject failed:', error);
        setDismissedApproval(null);
        setStickyPendingApproval(effectivePendingApproval);
        if (resolvedSessionId) {
          setPendingApproval(resolvedSessionId, effectivePendingApproval);
        }
      }
    })();
  }, [
    agentId,
    effectivePendingApproval?.id,
    effectivePendingApproval,
    isManualApproval,
    onRejectPendingTool,
    resolvedSessionId,
    setPendingApproval,
    suppressFillerAfterApproval,
  ]);

  // Track previous approval status to detect transitions
  const prevApprovalStatusRef = useRef<string | null>(null);

  // Clear speech queue when approval completes (prevents old TTS from replaying)
  useEffect(() => {
    const currentStatus = effectivePendingApproval?.status ?? null;
    const prevStatus = prevApprovalStatusRef.current;

    if (prevStatus === 'pending' && currentStatus !== 'pending') {
      setSpeechQueue([]);
    }

    prevApprovalStatusRef.current = currentStatus;
  }, [effectivePendingApproval?.status]);

  // Fallback: clear stale approval UI if execution already resolved but store didn't update.
  useEffect(() => {
    if (!effectivePendingApproval || !resolvedSessionId) {
      return;
    }
    const status = effectivePendingApproval.status;
    if (status && status !== 'pending') {
      setPendingApproval(resolvedSessionId, null);
      setStickyPendingApproval(null);
      return;
    }
    if (streamingHasPendingApproval === false) {
      setPendingApproval(resolvedSessionId, null);
      setStickyPendingApproval(null);
      return;
    }
    const executions = conversation?.toolExecutions ?? [];
    const matching = executions.find(execution => execution?.id === effectivePendingApproval.id);
    if (matching && matching.approvalStatus && matching.approvalStatus !== 'pending') {
      setPendingApproval(resolvedSessionId, null);
      setStickyPendingApproval(null);
    }
  }, [
    conversation?.toolExecutions,
    effectivePendingApproval,
    resolvedSessionId,
    setPendingApproval,
    streamingHasPendingApproval,
  ]);

  type DialogKind = 'assistant' | 'tool' | 'reasoning' | 'spoken' | 'system' | 'other';
  const fallbackDialog: { text: string; kind: DialogKind } | null = useMemo(() => {
    let latestText: string | null = null;
    let latestKind: DialogKind | null = null;
    let latestTimestamp = -1;

    const consider = (text: string, kind: DialogKind, timestamp: number) => {
      const trimmed = text.trim();
      if (!trimmed) {
        return;
      }
      if (timestamp >= latestTimestamp) {
        latestText = trimmed;
        latestKind = kind;
        latestTimestamp = timestamp;
      }
    };

    const messages = conversation?.messages ?? [];
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const message = messages[i];
      if (!message || message.role !== 'assistant') {
        continue;
      }
      const content = typeof message.content === 'string' ? message.content.trim() : '';
      if (!content) {
        continue;
      }
      const metadata = message.metadata as
        | { isReasoning?: boolean; providerEventType?: string }
        | undefined;
      const isProviderError =
        metadata?.providerEventType === 'provider_error' ||
        metadata?.providerEventType === 'provider_quota_exceeded';
      if (message.hidden && !isProviderError) {
        continue;
      }
      const kind =
        message.messageType === 'thought' || metadata?.isReasoning ? 'reasoning' : 'assistant';
      const timestamp = new Date(message.timestamp).getTime();
      consider(content, kind, Number.isFinite(timestamp) ? timestamp : 0);
      break;
    }

    const executions = conversation?.toolExecutions ?? [];
    for (let i = executions.length - 1; i >= 0; i -= 1) {
      const execution = executions[i];
      if (!execution) {
        continue;
      }
      const timestamp = new Date(execution.timestamp).getTime();
      const resolvedTimestamp = Number.isFinite(timestamp) ? timestamp : 0;
      const args = execution.arguments ?? {};
      if (execution.toolName === 'p1_avatar' && args.action === 'speak') {
        const text = typeof args.text === 'string' ? args.text.trim() : '';
        consider(text, 'spoken', resolvedTimestamp);
        break;
      }
      if (execution.toolName === 'p1_system' && args.action === 'respond_to_user') {
        const text = typeof args.finalMessage === 'string' ? args.finalMessage.trim() : '';
        consider(text, 'assistant', resolvedTimestamp);
        break;
      }
      const reason = resolveToolReason(execution as ToolExecutionRecord);
      if (reason) {
        consider(reason, 'tool', resolvedTimestamp);
        break;
      }
    }

    if (!latestText || !latestKind) {
      return null;
    }
    return { text: latestText, kind: latestKind };
  }, [conversation?.messages, conversation?.toolExecutions]);

  const lastRespondToUser = useMemo(() => {
    const executions = conversation?.toolExecutions ?? [];
    for (let i = executions.length - 1; i >= 0; i -= 1) {
      const execution = executions[i];
      if (!execution) {
        continue;
      }
      if (execution.toolName !== 'p1_system') {
        continue;
      }
      const args = execution.arguments ?? {};
      if (args.action !== 'respond_to_user') {
        continue;
      }
      const text = typeof args.finalMessage === 'string' ? args.finalMessage.trim() : '';
      if (text) {
        return {
          text,
          timestamp: normalizeDialogTimestamp(execution.timestamp),
        };
      }
    }
    return null;
  }, [conversation?.toolExecutions]);

  const lastFinalAssistantMessage = useMemo(() => {
    const messages = conversation?.messages ?? [];
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const message = messages[i];
      if (!message || message.role !== 'assistant') {
        continue;
      }
      if (message.hidden) {
        continue;
      }
      const metadata = message.metadata as { messageType?: string } | undefined;
      const messageType = metadata?.messageType;
      if (messageType && messageType !== 'message') {
        continue;
      }
      const content = typeof message.content === 'string' ? message.content.trim() : '';
      if (content) {
        return {
          text: content,
          timestamp: normalizeDialogTimestamp(message.timestamp),
        };
      }
    }
    return null;
  }, [conversation?.messages]);
  const sessionDialogText = conversation?.sessionContext?.lastDialogContent?.trim() ?? '';
  const sessionDialogKind = conversation?.sessionContext?.lastDialogKind ?? null;
  const sessionDialogUpdatedAt = normalizeDialogTimestamp(
    conversation?.sessionContext?.lastDialogUpdatedAt
  );
  type DialogCandidate = { text: string; kind: DialogKind | null; timestamp: number };
  const latestDialogCandidate = useMemo(() => {
    if (sessionDialogText && (sessionDialogKind === 'tool' || sessionDialogKind === 'spoken')) {
      return {
        text: sessionDialogText,
        kind: sessionDialogKind,
        timestamp: sessionDialogUpdatedAt,
      };
    }
    const candidates: DialogCandidate[] = [];
    if (sessionDialogText) {
      candidates.push({
        text: sessionDialogText,
        kind: sessionDialogKind ?? fallbackDialog?.kind ?? null,
        timestamp: sessionDialogUpdatedAt,
      });
    }
    if (lastRespondToUser?.text) {
      candidates.push({
        text: lastRespondToUser.text,
        kind: 'assistant',
        timestamp: lastRespondToUser.timestamp,
      });
    }
    if (lastFinalAssistantMessage?.text) {
      candidates.push({
        text: lastFinalAssistantMessage.text,
        kind: 'assistant',
        timestamp: lastFinalAssistantMessage.timestamp,
      });
    }
    if (fallbackDialog?.text?.trim()) {
      candidates.push({
        text: fallbackDialog.text.trim(),
        kind: fallbackDialog.kind ?? null,
        timestamp: 0,
      });
    }
    if (candidates.length === 0) {
      return null;
    }
    return candidates.reduce((latest, candidate) =>
      candidate.timestamp >= latest.timestamp ? candidate : latest
    );
  }, [
    fallbackDialog?.kind,
    fallbackDialog?.text,
    lastFinalAssistantMessage,
    lastRespondToUser,
    sessionDialogKind,
    sessionDialogText,
    sessionDialogUpdatedAt,
  ]);

  const resolvedDialogText = latestDialogCandidate?.text ?? '';
  const resolvedDialogKind = latestDialogCandidate?.kind ?? null;

  useEffect(() => {
    if (resolvedDialogKind !== 'spoken') {
      return;
    }
    const trimmed = resolvedDialogText.trim();
    if (!trimmed) {
      return;
    }
    setSpokenDialogHold(trimmed);
    // Pin spoken dialog briefly until playback starts so it can't be overwritten immediately.
    if (!effectivelySpeaking) {
      setSpokenDialogPendingPlayback(true);
      if (spokenDialogPendingTimeoutRef.current) {
        clearTimeout(spokenDialogPendingTimeoutRef.current);
        spokenDialogPendingTimeoutRef.current = null;
      }
      // Safety valve: if playback never starts, allow the UI to move on.
      spokenDialogPendingTimeoutRef.current = setTimeout(() => {
        setSpokenDialogPendingPlayback(false);
        spokenDialogPendingTimeoutRef.current = null;
      }, 8000);
    }
  }, [effectivelySpeaking, resolvedDialogKind, resolvedDialogText]);

  useEffect(() => {
    if (effectiveIsTTSPlaying && spokenDialogPendingPlayback) {
      // Playback started; stop pinning.
      if (spokenDialogPendingTimeoutRef.current) {
        clearTimeout(spokenDialogPendingTimeoutRef.current);
        spokenDialogPendingTimeoutRef.current = null;
      }
      setSpokenDialogPendingPlayback(false);
    }
  }, [effectiveIsTTSPlaying, spokenDialogPendingPlayback]);

  useEffect(() => {
    if (effectivelySpeaking || spokenDialogPendingPlayback) {
      if (spokenDialogClearTimeoutRef.current) {
        clearTimeout(spokenDialogClearTimeoutRef.current);
        spokenDialogClearTimeoutRef.current = null;
      }
      return;
    }
    if (!spokenDialogHold) {
      return;
    }
    spokenDialogClearTimeoutRef.current = setTimeout(() => {
      setSpokenDialogHold(null);
      spokenDialogClearTimeoutRef.current = null;
    }, 1200);
    return () => {
      if (spokenDialogClearTimeoutRef.current) {
        clearTimeout(spokenDialogClearTimeoutRef.current);
        spokenDialogClearTimeoutRef.current = null;
      }
    };
  }, [effectivelySpeaking, spokenDialogHold, spokenDialogPendingPlayback]);

  const errorDialogText = effectiveVoiceError ? `Error: ${effectiveVoiceError}` : '';
  const approvalDialogText =
    showApprovalActions && effectivePendingApproval
      ? (resolvePendingApprovalRequest(effectivePendingApproval) ??
        resolvePendingToolReason(effectivePendingApproval) ??
        '')
      : '';
  const shouldHoldSpokenDialog =
    Boolean(spokenDialogHold) && (effectivelySpeaking || spokenDialogPendingPlayback);
  const dialogSourceText = shouldHoldSpokenDialog ? spokenDialogHold! : resolvedDialogText;
  const dialogSourceKind = shouldHoldSpokenDialog ? 'spoken' : resolvedDialogKind;
  const displayDialogText = stripAllTTSFormatting(dialogSourceText, userInfoForSubstitution, {
    preserveWhitespace: true,
  });
  const awaitingUserMessage = conversation?.sessionContext?.awaitingUserMessage === true;
  const shouldShowFillerText =
    !approvalDialogText &&
    !displayDialogText &&
    effectiveIsLoading &&
    isWaitingForResponse &&
    !awaitingUserMessage;
  const fillerText = shouldShowFillerText
    ? stripAllTTSFormatting(
        getAgentFillerPhrase(fillerPhrases) ?? 'Give me a second...',
        userInfoForSubstitution,
        { preserveWhitespace: true }
      )
    : '';
  const isItalicDialogText =
    !errorDialogText && !approvalDialogText && dialogSourceKind !== 'spoken' && !fillerText;
  const effectiveDialogText =
    errorDialogText || approvalDialogText || displayDialogText || fillerText || '';

  useEffect(() => {
    if (!VOICE_DEBUG) {
      return;
    }
    const currentKey = {
      sessionId: resolvedSessionId,
      text: resolvedDialogText,
      kind: resolvedDialogKind,
    };
    const previous = lastDialogDebugRef.current;
    if (
      previous &&
      previous.sessionId === currentKey.sessionId &&
      previous.text === currentKey.text &&
      previous.kind === currentKey.kind
    ) {
      return;
    }
    lastDialogDebugRef.current = currentKey;
    voiceDebugLog('Dialog resolved:', {
      sessionId: resolvedSessionId,
      resolvedText: resolvedDialogText,
      resolvedKind: resolvedDialogKind,
      lastDialogContent: conversation?.sessionContext?.lastDialogContent ?? null,
      lastDialogKind: conversation?.sessionContext?.lastDialogKind ?? null,
      fallbackText: fallbackDialog?.text ?? null,
      fallbackKind: fallbackDialog?.kind ?? null,
      messageCount: conversation?.messages?.length ?? 0,
      toolCount: conversation?.toolExecutions?.length ?? 0,
      awaitingUserMessage: conversation?.sessionContext?.awaitingUserMessage ?? null,
      hiddenUntilUserMessage: conversation?.sessionContext?.hiddenUntilUserMessage ?? null,
      effectiveIsLoading,
    });
  }, [
    resolvedSessionId,
    resolvedDialogText,
    resolvedDialogKind,
    conversation?.sessionContext?.lastDialogContent,
    conversation?.sessionContext?.lastDialogKind,
    conversation?.sessionContext?.awaitingUserMessage,
    conversation?.sessionContext?.hiddenUntilUserMessage,
    conversation?.messages?.length,
    conversation?.toolExecutions?.length,
    fallbackDialog?.text,
    fallbackDialog?.kind,
    effectiveIsLoading,
  ]);

  const shouldRenderDialog = true;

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
      // Voice mode should always have *some* greeting; otherwise the UI can appear "blank".
      return 'Hi. What can I help you with?';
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
    const hasStreamingActivity = Boolean(
      streamingText &&
      !streamingText.trim().startsWith('{') &&
      !streamingText.trim().startsWith('[') &&
      streamingText.trim().length > 0
    );
    const hasActiveSessionWork = Boolean(
      effectiveIsLoading || isWaitingForResponse || hasStreamingActivity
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
      hasActiveSessionWork,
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
      hasActiveSessionWork ||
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
                    : hasActiveSessionWork
                      ? 'sessionAlreadyActive'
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
    const immediateDisplayText = stripAllTTSFormatting(phrase, userInfoForSubstitution, {
      preserveWhitespace: true,
    });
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
    streamingText,
    effectiveIsLoading,
    isWaitingForResponse,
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
    if (
      lastQueuedTextRef.current &&
      isNearDuplicateUserQueueText(normalized, lastQueuedTextRef.current) &&
      Date.now() - lastQueuedAtRef.current < 2000
    ) {
      return;
    }

    setUserMessageQueue(prev => {
      // Also check if text is already in queue (HMR safety)
      if (prev.some(msg => isNearDuplicateUserQueueText(msg.text, text))) return prev;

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
      if (
        effectiveLastUserMessage &&
        isNearDuplicateUserQueueText(text, effectiveLastUserMessage)
      ) {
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
  const handleAvatarError = useCallback((error: Error) => {
    console.error('[VoiceChatContainer] Avatar failed to load:', error);
    setIsLoaded(true);
  }, []);

  const handleRequestMoveTo = useCallback(
    (target: { x: number; y: number; z: number }) => {
      requestMoveTo(target);
    },
    [requestMoveTo]
  );
  const handleMoveComplete = useCallback(() => {
    clearMoveTarget();
    // Only force idle if we were walking for locomotion.
    if (currentAnimationRef.current === 'walking') {
      setAnimationWithLoop('idle', false);
    }
  }, [clearMoveTarget, setAnimationWithLoop]);

  useEffect(() => {
    if (isLoaded) {
      return;
    }
    const timeoutId = window.setTimeout(() => {
      if (!isLoaded) {
        console.warn('[VoiceChatContainer] Avatar load timed out, continuing without it.');
        setIsLoaded(true);
      }
    }, 15000);
    return () => window.clearTimeout(timeoutId);
  }, [isLoaded, modelPath]);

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
          animationLoop={currentAnimationLoop}
          isSpeaking={effectivelySpeaking}
          audioLevel={effectiveAudioLevel}
          sceneState={sceneState}
          sceneId={avatarScene}
          lookTarget={lookTarget}
          moveTarget={moveTarget}
          mimicFrameRef={mimicFrameRef}
          phonemeSchedule={effectivePhonemeSchedule}
          audioStartTime={effectiveAudioStartTime}
          onRequestMoveTo={handleRequestMoveTo}
          onMoveComplete={handleMoveComplete}
          onLoad={handleAvatarLoad}
          onError={handleAvatarError}
          onProgress={setLoadingProgress}
          onAnimationComplete={wrappedOnAnimationComplete}
        />

        {/* Motion capture (mimic) capture loop. Only mounted when tool requests mimic. */}
        {resolvedSessionId && mimicRequest && (
          <BodyMimicCapture
            sessionId={resolvedSessionId}
            request={mimicRequest}
            onFrame={updateMimicFrame}
            apiBaseUrl={getApiBaseUrl()}
            showPreview={false}
          />
        )}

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
          {showFollowUpList ? (
            <VoiceChatFollowUpPanel
              phrases={trimmedFollowUps}
              onSelect={phrase => {
                if (resolvedSessionId) {
                  triggerSuggestion(resolvedSessionId, phrase);
                }
              }}
            />
          ) : null}
          {/* Approval buttons - stacked vertically above dialog, right-aligned */}
          {showApprovalActions ? (
            <VoiceChatApprovalPanel
              approving={effectiveIsApproving}
              rejecting={effectiveIsRejecting}
              primaryLabel={approvalPrimaryLabel}
              secondaryLabel={approvalSecondaryLabel}
              onApprove={handleApprovePendingToolClick}
              onReject={handleRejectPendingToolClick}
              onViewDetails={onViewApprovalDetails}
            />
          ) : null}
          {/* Dialog box - full width at bottom */}
          <div className="mx-2 mb-2">
            {shouldRenderDialog && (
              <VoiceChatDialogPanel
                agentName={agentName}
                text={effectiveDialogText}
                italic={isItalicDialogText}
                resetKey={resolvedSessionId ?? `mount:${mountIdRef.current}`}
                onOpenReasoning={
                  resolvedSessionId
                    ? () => setShowReasoningDialog(resolvedSessionId, true)
                    : undefined
                }
              />
            )}
          </div>
        </div>
      )}
    </div>
  );
});

export default VoiceChatContainer;

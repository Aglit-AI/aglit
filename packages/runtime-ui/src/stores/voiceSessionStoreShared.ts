import type { SessionPausedAction } from '@aglit-ai/types';

// Approval handler callbacks (stored outside zustand for function references)
export interface ApprovalHandlers {
  onApproveTool: () => void;
  onRejectTool: () => void;
  onApproveAllTools: () => void;
  onViewApprovalDetails: () => void;
}

const approvalHandlersMap = new Map<string, ApprovalHandlers>();

export type TTSPlayerFn = (audioPath: string) => Promise<void>;
const ttsPlayerMap = new Map<string, TTSPlayerFn>();

export function registerTTSPlayer(sessionId: string, player: TTSPlayerFn): void {
  ttsPlayerMap.set(sessionId, player);
}

export function unregisterTTSPlayer(sessionId: string): void {
  ttsPlayerMap.delete(sessionId);
}

export function getTTSPlayer(sessionId: string): TTSPlayerFn | undefined {
  return ttsPlayerMap.get(sessionId);
}

export function registerApprovalHandlers(sessionId: string, handlers: ApprovalHandlers): void {
  approvalHandlersMap.set(sessionId, handlers);
}

export function unregisterApprovalHandlers(sessionId: string): void {
  approvalHandlersMap.delete(sessionId);
}

export function getApprovalHandlers(sessionId: string): ApprovalHandlers | undefined {
  return approvalHandlersMap.get(sessionId);
}

export interface TTSPhoneme {
  phoneme: string;
  start: number;
  end: number;
}

export interface SpeakerSegment {
  speaker: string;
  text: string;
  start: number;
  end: number;
}

export type RecordingState = 'idle' | 'recording' | 'processing';

export interface VoiceSessionState {
  recordingState: RecordingState;
  micAudioLevel: number;
  isVoiceMode: boolean;
  voiceCommand: 'start' | 'stop' | null;
  isDictating: boolean;
  dictationCommand: 'start' | 'stop' | null;
  isTTSPlaying: boolean;
  ttsAudioLevel: number;
  phonemeSchedule: TTSPhoneme[] | null;
  audioStartTime: number | null;
  voiceTranscription: string | null;
  lastUserMessage: string | null;
  speakerSegments: SpeakerSegment[];
  voiceError: string | null;
  isWakeWordListening: boolean;
  summonGreeting: string | null;
  pendingWakeWordMessage: string | null;
  lastSummonKey: string | null;
  lastSummonAt: number | null;
  wakeWordMessageDispatched: boolean;
  pendingApproval: SessionPausedAction | null;
  isApproving: boolean;
  isRejecting: boolean;
  agentName: string | null;
  agentId: string | null;
  isLoading: boolean;
  streamingOutput: string | null;
  textTimelineStreamingOutput: string | null;
  textTimelineStreamingIsSyntheticFiller: boolean;
  textTimelineExamplePhrases: string[];
  textTimelinePendingApprovalOverride: SessionPausedAction | null;
  textTimelineHasOlderHistory: boolean;
  textTimelineLoadingOlderHistory: boolean;
  textTimelineLoadOlderHistoryRequestNonce: number;
  textTimelineAssistantDialogOpenRequestNonce: number;
  textTimelineTodoDialogOpenRequestNonce: number;
  textTimelineApprovalDialogOpenRequestNonce: number;
  textTimelineExamplePhraseSelectRequestNonce: number;
  textTimelineExamplePhraseSelectValue: string | null;
  voiceServerLoopEnabled: boolean;
  isCompact: boolean;
  greetingTrigger: number;
  pendingStreamClick: string | null;
  pendingSuggestion: string | null;
  showReasoningDialog: boolean;
  pendingQueuedMessageFiller: string | null;
}

export interface VoiceSessionActions {
  setRecordingState: (sessionId: string, state: RecordingState) => void;
  setMicAudioLevel: (sessionId: string, level: number) => void;
  setVoiceMode: (sessionId: string, enabled: boolean) => void;
  requestVoiceStart: (sessionId: string) => void;
  requestVoiceStop: (sessionId: string) => void;
  clearVoiceCommand: (sessionId: string) => void;
  setDictating: (sessionId: string, enabled: boolean) => void;
  requestDictationStart: (sessionId: string) => void;
  requestDictationStop: (sessionId: string) => void;
  clearDictationCommand: (sessionId: string) => void;
  setTTSPlaying: (sessionId: string, playing: boolean) => void;
  setTTSAudioLevel: (sessionId: string, level: number) => void;
  setPhonemeSchedule: (
    sessionId: string,
    schedule: TTSPhoneme[] | null,
    startTime: number | null
  ) => void;
  updateAudioStartTime: (sessionId: string, startTime: number) => void;
  setVoiceTranscription: (sessionId: string, text: string | null) => void;
  setLastUserMessage: (sessionId: string, text: string | null) => void;
  setSpeakerSegments: (sessionId: string, segments: SpeakerSegment[]) => void;
  setVoiceError: (sessionId: string, error: string | null) => void;
  setWakeWordListening: (sessionId: string, listening: boolean) => void;
  setSummonGreeting: (sessionId: string, greeting: string | null) => void;
  clearSummonGreeting: (sessionId: string) => void;
  queueWakeWordMessage: (sessionId: string, message: string) => void;
  clearWakeWordMessage: (sessionId: string) => void;
  setWakeWordMessageDispatched: (sessionId: string, dispatched: boolean) => void;
  setLastSummonKey: (sessionId: string, key: string, timestamp: number) => void;
  setPendingApproval: (sessionId: string, approval: SessionPausedAction | null) => void;
  setApprovalLoading: (sessionId: string, isApproving: boolean, isRejecting: boolean) => void;
  setSessionMetadata: (sessionId: string, agentId: string | null, agentName: string | null) => void;
  setLoading: (sessionId: string, loading: boolean) => void;
  setStreamingOutput: (sessionId: string, output: string | null) => void;
  setTextTimelineStreaming: (
    sessionId: string,
    output: string | null,
    isSyntheticFiller: boolean
  ) => void;
  setTextTimelineExamplePhrases: (sessionId: string, phrases: string[]) => void;
  setTextTimelinePendingApprovalOverride: (
    sessionId: string,
    pendingApproval: SessionPausedAction | null
  ) => void;
  setTextTimelineHistoryState: (
    sessionId: string,
    state: { hasOlderHistory: boolean; loadingOlderHistory: boolean }
  ) => void;
  requestTextTimelineLoadOlderHistory: (sessionId: string) => void;
  requestTextTimelineAssistantDialogOpen: (sessionId: string) => void;
  requestTextTimelineTodoDialogOpen: (sessionId: string) => void;
  requestTextTimelineApprovalDialogOpen: (sessionId: string) => void;
  requestTextTimelineExamplePhraseSelect: (sessionId: string, phrase: string) => void;
  setUIConfig: (
    sessionId: string,
    config: { voiceServerLoopEnabled?: boolean; isCompact?: boolean }
  ) => void;
  triggerGreeting: (sessionId: string) => void;
  triggerStreamClick: (sessionId: string, streamId: string) => void;
  clearStreamClick: (sessionId: string) => void;
  triggerSuggestion: (sessionId: string, text: string) => void;
  clearSuggestion: (sessionId: string) => void;
  setShowReasoningDialog: (sessionId: string, show: boolean) => void;
  triggerQueuedMessageFiller: (sessionId: string, fillerText: string) => void;
  clearQueuedMessageFiller: (sessionId: string) => void;
  clearSession: (sessionId: string) => void;
  getSessionState: (sessionId: string) => VoiceSessionState;
}

export interface VoiceSessionStore extends VoiceSessionActions {
  sessions: Record<string, VoiceSessionState>;
}

export const DEFAULT_SESSION_STATE: VoiceSessionState = {
  recordingState: 'idle',
  micAudioLevel: 0,
  isVoiceMode: false,
  voiceCommand: null,
  isDictating: false,
  dictationCommand: null,
  isTTSPlaying: false,
  ttsAudioLevel: 0,
  phonemeSchedule: null,
  audioStartTime: null,
  voiceTranscription: null,
  lastUserMessage: null,
  speakerSegments: [],
  voiceError: null,
  isWakeWordListening: false,
  summonGreeting: null,
  pendingWakeWordMessage: null,
  lastSummonKey: null,
  lastSummonAt: null,
  wakeWordMessageDispatched: false,
  pendingApproval: null,
  isApproving: false,
  isRejecting: false,
  agentName: null,
  agentId: null,
  isLoading: false,
  streamingOutput: null,
  textTimelineStreamingOutput: null,
  textTimelineStreamingIsSyntheticFiller: false,
  textTimelineExamplePhrases: [],
  textTimelinePendingApprovalOverride: null,
  textTimelineHasOlderHistory: false,
  textTimelineLoadingOlderHistory: false,
  textTimelineLoadOlderHistoryRequestNonce: 0,
  textTimelineAssistantDialogOpenRequestNonce: 0,
  textTimelineTodoDialogOpenRequestNonce: 0,
  textTimelineApprovalDialogOpenRequestNonce: 0,
  textTimelineExamplePhraseSelectRequestNonce: 0,
  textTimelineExamplePhraseSelectValue: null,
  voiceServerLoopEnabled: false,
  isCompact: false,
  greetingTrigger: 0,
  pendingStreamClick: null,
  pendingSuggestion: null,
  showReasoningDialog: false,
  pendingQueuedMessageFiller: null,
};

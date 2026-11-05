import { useCallback, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';

import type { Provider, SessionConversation, SessionMessage } from '@aglit-ai/types';
import { normalizeProviderInput, providerDisplayLabel } from '@aglit-ai/types';
import type { ChatAgentSummary } from './types';
import { useSessionConversationStore } from '../../../stores/sessionConversationStore';
import { useVoiceSessionStore } from '../../../stores/voiceSessionStore';

const MAX_PROVIDER_EVENT_DETAIL_CHARS = 320;
const QUOTA_ERROR_PHRASE = "you've used up your limits";
const QUOTA_ERROR_TOKENS = [
  'quota exceeded',
  'resource exhausted',
  'insufficient quota',
  'billing',
  'rate limit',
  'too many requests',
  'usage limit',
  'usage limits',
  'http 429',
  'error 429',
  'status 429',
  '429',
];
const AUTH_ERROR_TOKENS = [
  'unauthorized',
  'unauthorised',
  'authentication required',
  'auth required',
  'unauthenticated',
  'invalid api key',
  'invalid_api_key',
  'invalid token',
  'token expired',
  'expired token',
  'verify your account',
  'account verification',
  'verification required',
  'verify your identity',
  'permission denied',
  'permission_denied',
  'forbidden',
  'validation_required',
  'http 401',
  'status 401',
  'error 401',
  '401',
  'http 403',
  'status 403',
  'error 403',
  '403',
];
const TERMINAL_CAPACITY_TOKENS = ['terminal quota', 'terminalquotaerror', 'terminal capacity'];
const TRANSIENT_CAPACITY_TOKENS = [
  'exhausted your capacity',
  'capacity on this model',
  'quota will reset after',
  'limit will reset after',
  'retryablequotaerror',
  'retryable quota',
  'capacity throttling',
];
const HARD_QUOTA_TOKENS = [
  "you've used up your limits",
  'used up your limits',
  'usage limit reached',
  'usage limit',
  'purchase more credits',
  'buy more credits',
  'credits remaining',
  'your limit resets',
  'limit resets',
  'limit will reset',
  'upgrade your plan',
  'upgrade to',
  'billing required',
  'payment required',
  'plan required',
  'subscription required',
];
const TRANSIENT_PROVIDER_TRANSPORT_ERROR_PATTERN =
  /\b(?:REST API error:\s*50[234]|Tunnel Error \(HTTP 50[234]\)|HTTP 50[234]|Bad Gateway|Gateway Timeout)\b/i;
const RECOVERABLE_CODEX_NEGOTIATION_ERROR_PATTERN = /\bstore must be set to false\b/i;
const RECOVERABLE_CODEX_COMPACTION_ERROR_PATTERN =
  /does not support server-side compaction|"param"\s*:\s*"compact_threshold"/i;

export const isTransientProviderTransportError = (message: string): boolean =>
  TRANSIENT_PROVIDER_TRANSPORT_ERROR_PATTERN.test(message) ||
  RECOVERABLE_CODEX_NEGOTIATION_ERROR_PATTERN.test(message) ||
  RECOVERABLE_CODEX_COMPACTION_ERROR_PATTERN.test(message);

type ProviderEventPrimitive = string | number | boolean | null;
type ProviderEventValue = ProviderEventPrimitive | ProviderEventMap | ProviderEventValue[];
type ProviderEventMap = {
  [key: string]: ProviderEventValue | undefined;
};

export type ProviderErrorStreamEvent = {
  type: string;
  provider?: string;
  message?: string;
  details?: ProviderEventValue;
  model?: string;
  status?: number | string | null;
  statusCode?: number | string | null;
  httpStatus?: number | string | null;
  [key: string]: ProviderEventValue | undefined;
};

export type ProviderQuotaDialogState = {
  provider: Provider | null;
  providerLabel: string;
  message: string;
  sessionId: string;
  kind: 'quota' | 'account';
};

export type ProviderAuthRequiredPayload = {
  provider: Provider | null;
  providerLabel: string;
  sessionId: string;
  message?: string | null;
  retryMessage?: string | null;
};

export type HandleProviderErrorEvent = (
  event: ProviderErrorStreamEvent,
  trackedSessionId: string
) => boolean;

type ProviderActivityState = {
  isStreaming: boolean;
  hasPendingApproval: boolean;
  lastActivity: number;
};

type UseProviderErrorEventsParams = {
  currentSession: SessionConversation | null;
  resolvedAgent: ChatAgentSummary | null;
  onProviderAuthRequired?: (payload: ProviderAuthRequiredPayload) => void;
  setCurrentSession: Dispatch<SetStateAction<SessionConversation | null>>;
  setSlowTextFillerPending: Dispatch<SetStateAction<boolean>>;
  setSlowTextFillerText: Dispatch<SetStateAction<string>>;
  setStreamingOutput: Dispatch<SetStateAction<string>>;
  setLoading: Dispatch<SetStateAction<boolean>>;
  markSessionActive: (sessionId: string, state: ProviderActivityState) => void;
  sessionEndedRef: MutableRefObject<boolean>;
  lastProviderErrorSignatureRef: MutableRefObject<Record<string, string>>;
  streamingBufferRef: MutableRefObject<string>;
  syntheticFillerTextRef: MutableRefObject<string | null>;
  info: (message: string) => void;
};

type MessageMetadata = Record<
  string,
  string | number | boolean | null | undefined | Record<string, string | number | boolean | null>
>;

const normalizeProviderEventDetail = (value: string): string | null => {
  const compact = value.replace(/\s+/g, ' ').trim();
  if (!compact) {
    return null;
  }
  return compact.length > MAX_PROVIDER_EVENT_DETAIL_CHARS
    ? `${compact.slice(0, MAX_PROVIDER_EVENT_DETAIL_CHARS).trimEnd()}...`
    : compact;
};

const asProviderEventMap = (value: ProviderEventValue | undefined): ProviderEventMap | null => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }
  return value;
};

const extractProviderEventDetailText = (
  value: ProviderEventValue | undefined,
  depth: number = 0
): string | null => {
  if (depth > 2 || value === null || value === undefined) {
    return null;
  }
  if (typeof value === 'string') {
    return normalizeProviderEventDetail(value);
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const candidate = extractProviderEventDetailText(item, depth + 1);
      if (candidate) {
        return candidate;
      }
    }
    return null;
  }
  const record = asProviderEventMap(value);
  if (!record) {
    return null;
  }
  const keys = ['detail', 'error', 'message', 'reason', 'stderr', 'stdout'] as const;
  for (const key of keys) {
    const candidate = extractProviderEventDetailText(record[key], depth + 1);
    if (candidate) {
      return candidate;
    }
  }
  return null;
};

const isGenericProviderFailureMessage = (value: string): boolean => {
  const normalized = value.trim().toLowerCase();
  if (!normalized) {
    return false;
  }
  return (
    normalized === 'sorry, something went wrong. please try again later.' ||
    normalized.endsWith('encountered an error and stopped responding.')
  );
};

const isHardQuotaMessage = (value: string): boolean => {
  const normalized = value.trim().toLowerCase();
  if (!normalized) {
    return false;
  }
  return HARD_QUOTA_TOKENS.some(token => normalized.includes(token));
};

const isQuotaErrorMessage = (value: string): boolean => {
  const normalized = value.trim().toLowerCase();
  if (!normalized) {
    return false;
  }
  if (normalized.includes(QUOTA_ERROR_PHRASE)) {
    return true;
  }
  if (normalized.includes('quota') || normalized.includes('resource exhausted')) {
    return true;
  }
  return QUOTA_ERROR_TOKENS.some(token => normalized.includes(token));
};

const isTerminalCapacityMessage = (value: string): boolean => {
  const normalized = value.trim().toLowerCase();
  if (!normalized) {
    return false;
  }
  return TERMINAL_CAPACITY_TOKENS.some(token => normalized.includes(token));
};

const isTransientCapacityMessage = (value: string): boolean => {
  const normalized = value.trim().toLowerCase();
  if (!normalized) {
    return false;
  }
  if (isTerminalCapacityMessage(value)) {
    return true;
  }
  return TRANSIENT_CAPACITY_TOKENS.some(token => normalized.includes(token));
};

const isAuthErrorMessage = (value: string): boolean => {
  const normalized = value.trim().toLowerCase();
  if (!normalized) {
    return false;
  }
  return AUTH_ERROR_TOKENS.some(token => normalized.includes(token));
};

const hasAuthStatus = (value: ProviderEventValue | undefined): boolean => {
  if (value === null || value === undefined) {
    return false;
  }
  if (typeof value === 'number') {
    return value === 401 || value === 403;
  }
  if (typeof value === 'string') {
    return /\b(401|403)\b/.test(value);
  }
  if (Array.isArray(value)) {
    return value.some(entry => hasAuthStatus(entry));
  }
  if (typeof value === 'boolean') {
    return false;
  }
  return (
    hasAuthStatus(value.status) ||
    hasAuthStatus(value.statusCode) ||
    hasAuthStatus(value.httpStatus) ||
    hasAuthStatus(value.code) ||
    hasAuthStatus(value.errorCode)
  );
};

const resolveModelLabel = (value: ProviderEventValue | undefined): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
};

const resolveLatestUserMessage = (session: SessionConversation | null): string | null => {
  const sessionMessages = session?.messages ?? [];
  for (let index = sessionMessages.length - 1; index >= 0; index -= 1) {
    const candidate = sessionMessages[index];
    if (candidate.role !== 'user' || candidate.hidden === true) {
      continue;
    }
    if (typeof candidate.content !== 'string') {
      continue;
    }
    const trimmed = candidate.content.trim();
    if (trimmed) {
      return trimmed;
    }
  }
  return null;
};

const findAssistantReplacementIndex = (
  messages: SessionMessage[],
  fallbackMessage: string,
  rawMessage: string | null,
  shouldOverrideMessage: boolean
): number => {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const candidate = messages[index];
    if (candidate.role === 'user') {
      break;
    }
    if (candidate.role !== 'assistant' || typeof candidate.content !== 'string') {
      continue;
    }
    const candidateContent = candidate.content.trim();
    if (
      candidateContent === fallbackMessage ||
      (Boolean(shouldOverrideMessage) && candidateContent === rawMessage)
    ) {
      return index;
    }
    if (candidateContent) {
      break;
    }
  }
  return -1;
};

export const useProviderErrorEvents = (params: UseProviderErrorEventsParams) => {
  const {
    currentSession,
    resolvedAgent,
    onProviderAuthRequired,
    setCurrentSession,
    setSlowTextFillerPending,
    setSlowTextFillerText,
    setStreamingOutput,
    setLoading,
    markSessionActive,
    sessionEndedRef,
    lastProviderErrorSignatureRef,
    streamingBufferRef,
    syntheticFillerTextRef,
    info,
  } = params;

  const handleProviderErrorEvent = useCallback<HandleProviderErrorEvent>(
    (event, trackedSessionId) => {
      if (
        event.type !== 'provider_error' &&
        event.type !== 'provider_quota_exceeded' &&
        event.type !== 'providerError' &&
        event.type !== 'error'
      ) {
        return false;
      }

      if (event.source === 'native_voice_error' && typeof event.nativeVoiceCallId === 'string') {
        // This event is already scoped by the owned chat stream. The voice hook
        // also checks the call ID, so a replay cannot stop a later call.
        window.dispatchEvent(new CustomEvent('aglitNativeCodexVoiceFailed', { detail: {
          sessionId: trackedSessionId, callId: event.nativeVoiceCallId,
          message: typeof event.message === 'string' ? event.message : 'Native voice disconnected.',
        } }));
        return true;
      }

      const eventTimestamp =
        typeof event.timestamp === 'number'
          ? event.timestamp
          : typeof event.timestamp === 'string'
            ? Date.parse(event.timestamp)
            : NaN;
      const messages = currentSession?.id === trackedSessionId ? currentSession.messages : [];
      // Replayed errors belong to their original turn, even after hydration/reconnect.
      if (
        Number.isFinite(eventTimestamp) &&
        messages.some(
          message =>
            (message.role === 'user' || message.role === 'assistant') &&
            new Date(message.timestamp).getTime() > eventTimestamp
        )
      ) {
        return true;
      }

      const clearProviderErrorStreamingState = () => {
        setSlowTextFillerPending(false);
        setSlowTextFillerText('');
        setStreamingOutput('');
        syntheticFillerTextRef.current = null;
        streamingBufferRef.current = '';
        markSessionActive(trackedSessionId, {
          isStreaming: false,
          hasPendingApproval: false,
          lastActivity: Date.now(),
        });
      };

      const providerNameRaw =
        typeof event.provider === 'string' && event.provider.trim().length > 0
          ? event.provider.trim()
          : null;
      const normalizedProvider =
        normalizeProviderInput(providerNameRaw ?? undefined) ??
        normalizeProviderInput(currentSession?.sessionContext?.providerSettings?.chatProvider) ??
        normalizeProviderInput(resolvedAgent?.providerSettings?.chatProvider) ??
        null;
      const providerDisplay =
        normalizedProvider !== null ? providerDisplayLabel(normalizedProvider) : null;
      const providerLabel = providerDisplay ?? providerNameRaw ?? 'Provider';
      const errorMessage = event.message ?? event.error;
      const messageTextRaw =
        typeof errorMessage === 'string' && errorMessage.trim().length > 0
          ? errorMessage.trim()
          : null;
      const detailText = extractProviderEventDetailText(event.details);
      const details = asProviderEventMap(event.details);
      const statusValue =
        event.status ??
        event.statusCode ??
        event.httpStatus ??
        details?.status ??
        details?.statusCode ??
        details?.httpStatus ??
        details?.code ??
        details?.errorCode ??
        null;
      const isAuthRequired =
        hasAuthStatus(statusValue) ||
        (messageTextRaw ? isAuthErrorMessage(messageTextRaw) : false) ||
        (detailText ? isAuthErrorMessage(detailText) : false);
      const hasQuotaHint =
        (messageTextRaw ? isQuotaErrorMessage(messageTextRaw) : false) ||
        (detailText ? isQuotaErrorMessage(detailText) : false);
      const isQuotaExceeded = event.type === 'provider_quota_exceeded' || hasQuotaHint;
      const isTransientCapacity =
        (messageTextRaw ? isTransientCapacityMessage(messageTextRaw) : false) ||
        (detailText ? isTransientCapacityMessage(detailText) : false);
      const quotaTextForHeuristics = `${messageTextRaw ?? ''}\n${detailText ?? ''}`.trim();
      const quotaTextLower = quotaTextForHeuristics.toLowerCase();
      const shouldTreatQuotaAsCapacity =
        isTransientCapacity ||
        (!isHardQuotaMessage(quotaTextForHeuristics) &&
          (quotaTextLower.includes('rate limit') ||
            quotaTextLower.includes('too many requests') ||
            quotaTextLower.includes('http 429') ||
            quotaTextLower.includes('status 429') ||
            quotaTextLower.includes(' 429') ||
            quotaTextLower.includes('resource exhausted')));
      const shouldKeepSessionOpenOnProviderError = isQuotaExceeded && shouldTreatQuotaAsCapacity;
      const isTransportOnlyProviderError = isTransientProviderTransportError(
        [messageTextRaw, detailText].filter(Boolean).join(' ')
      );
      const modelLabel =
        resolveModelLabel(event.model) ??
        resolveModelLabel(currentSession?.sessionContext?.providerSettings?.chatModel) ??
        resolveModelLabel(resolvedAgent?.providerSettings?.chatModel);
      const errorSignature = [
        event.timestamp ??
          [...messages].reverse().find(message => message.role === 'user')?.id ??
          '',
        event.type,
        providerLabel,
        messageTextRaw ?? '',
        detailText ?? '',
        modelLabel ?? '',
      ].join('|');
      const lastErrorSignature = lastProviderErrorSignatureRef.current[trackedSessionId];
      if (lastErrorSignature === errorSignature) {
        if (isTransportOnlyProviderError) {
          markSessionActive(trackedSessionId, {
            lastActivity: Date.now(),
            isStreaming: true,
            hasPendingApproval: false,
          });
          sessionEndedRef.current = false;
          return true;
        }
        clearProviderErrorStreamingState();
        setLoading(false);
        sessionEndedRef.current = !shouldKeepSessionOpenOnProviderError;
        return true;
      }
      lastProviderErrorSignatureRef.current[trackedSessionId] = errorSignature;

      if (isQuotaExceeded && shouldTreatQuotaAsCapacity) {
        info(
          `${providerLabel} is running into capacity issues right now. ` +
            'Please try again in a bit or switch providers.'
        );
        clearProviderErrorStreamingState();
        setLoading(false);
        sessionEndedRef.current = false;
        return true;
      }

      const quotaMessage = `You've used up your limits for ${providerLabel}${
        modelLabel ? ` for model ${modelLabel}` : ''
      }. Upgrade your plan or swap accounts to continue.`;
      const authMessage = `Account verification required for ${providerLabel}. Verify or swap accounts to continue.`;
      const rawMessageWithDetail =
        !isAuthRequired &&
        !isQuotaExceeded &&
        messageTextRaw &&
        detailText &&
        isGenericProviderFailureMessage(messageTextRaw)
          ? `${messageTextRaw}\n\n${detailText}`
          : messageTextRaw;
      const shouldOverrideMessage = Boolean(
        isQuotaExceeded && messageTextRaw && messageTextRaw !== quotaMessage
      );
      const fallbackMessage = isAuthRequired
        ? authMessage
        : rawMessageWithDetail && !isQuotaExceeded
          ? rawMessageWithDetail
          : isQuotaExceeded
            ? quotaMessage
            : detailText
              ? `${providerLabel} encountered an error: ${detailText}`
              : `${providerLabel} encountered an error and stopped responding.`;
      const isTransportOnlyProviderErrorForDisplay =
        !isAuthRequired && !isQuotaExceeded && isTransportOnlyProviderError;

      if (isAuthRequired && onProviderAuthRequired) {
        onProviderAuthRequired({
          provider: normalizedProvider,
          providerLabel,
          sessionId: trackedSessionId,
          message: fallbackMessage,
          retryMessage: resolveLatestUserMessage(currentSession),
        });
      }

      const providerMetadata: MessageMetadata = {
        providerEventType: isQuotaExceeded ? 'provider_quota_exceeded' : 'provider_error',
        provider: providerLabel,
        ...(isTransportOnlyProviderErrorForDisplay
          ? {
              hiddenFromMainChat: true,
              transportOnlyProviderError: true,
              debugMessage: fallbackMessage,
            }
          : null),
      };
      const activeMessages =
        currentSession?.id === trackedSessionId && Array.isArray(currentSession.messages)
          ? currentSession.messages
          : [];
      const replacementIndex = findAssistantReplacementIndex(
        activeMessages,
        fallbackMessage,
        messageTextRaw,
        shouldOverrideMessage
      );
      const replacementMessage = replacementIndex >= 0 ? activeMessages[replacementIndex] : null;
      const replacementContent =
        shouldOverrideMessage && replacementMessage && replacementMessage.content === messageTextRaw
          ? quotaMessage
          : fallbackMessage;

      const providerEventMessage: SessionMessage = {
        id: crypto.randomUUID(),
        role: 'assistant',
        content: fallbackMessage,
        timestamp: Number.isFinite(eventTimestamp) ? new Date(eventTimestamp) : new Date(),
        messageType: 'message',
        metadata: providerMetadata,
      };

      if (!isTransportOnlyProviderErrorForDisplay) {
        setCurrentSession(prev => {
          if (!prev || prev.id !== trackedSessionId) {
            return prev;
          }
          const nextMessages = [...prev.messages];
          const targetIndex = findAssistantReplacementIndex(
            nextMessages,
            fallbackMessage,
            messageTextRaw,
            shouldOverrideMessage
          );
          if (targetIndex >= 0) {
            const target = nextMessages[targetIndex];
            const targetMetadata = (target.metadata ?? {}) as MessageMetadata;
            nextMessages[targetIndex] = {
              ...target,
              timestamp: providerEventMessage.timestamp,
              content:
                shouldOverrideMessage && target.content === messageTextRaw
                  ? quotaMessage
                  : target.content,
              messageType: 'message',
              metadata: {
                ...targetMetadata,
                ...providerMetadata,
              },
            };
          } else {
            nextMessages.push(providerEventMessage);
          }
          return {
            ...prev,
            messages: nextMessages,
            lastActivity: new Date(),
          };
        });

        if (replacementIndex >= 0) {
          useSessionConversationStore
            .getState()
            .updateLastAssistantMessage(trackedSessionId, replacementContent);
        } else {
          useSessionConversationStore
            .getState()
            .appendMessage(trackedSessionId, providerEventMessage);
        }

        useSessionConversationStore
          .getState()
          .setLastDialogContent(trackedSessionId, fallbackMessage, {
            kind: 'assistant',
            updatedAt: Date.now(),
          });
        useVoiceSessionStore.getState().setVoiceError(trackedSessionId, fallbackMessage);
      }

      if (isTransportOnlyProviderErrorForDisplay) {
        markSessionActive(trackedSessionId, {
          lastActivity: Date.now(),
          isStreaming: true,
          hasPendingApproval: false,
        });
        sessionEndedRef.current = false;
        return true;
      }

      clearProviderErrorStreamingState();
      setLoading(false);
      sessionEndedRef.current = !shouldKeepSessionOpenOnProviderError;
      return true;
    },
    [
      currentSession,
      info,
      lastProviderErrorSignatureRef,
      markSessionActive,
      onProviderAuthRequired,
      resolvedAgent,
      sessionEndedRef,
      setCurrentSession,
      setLoading,
      setSlowTextFillerPending,
      setSlowTextFillerText,
      setStreamingOutput,
      streamingBufferRef,
      syntheticFillerTextRef,
    ]
  );

  return { handleProviderErrorEvent };
};

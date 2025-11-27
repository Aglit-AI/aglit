import {
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from 'react';

import type {
  AgentConfig,
  AgentExamplePhrase,
  Provider,
  SessionConversation,
  SessionLiveStreamSnapshot,
  SessionMessage,
  SessionMessageAttachment,
  SessionPausedAction,
  SessionQueuedMessage,
  ToolExecutionRecord,
} from '@aglit-ai/types';
import { REMOTE_ACCESS_ROUTES } from '@aglit-ai/types';
import type { LiveStreamEvent } from '@aglit-ai/types/dist/live-stream-types';
import { SessionStreamType } from '../../../types/sessionStreamTypes';
import type { StreamInteractionDefinition } from '../../../types/streamInteractionTypes';
import type { ChatAgentSummary, ChatDialogProps, StreamPreferences } from './types';

import api from '../../../hooks/api';
import { sessionEventsManager } from '../../../hooks/internal/sessionEventsManager';
import { streamProviderInvocation } from '../../../hooks/useProviderInvocationStream';
import { useToast } from '../../../hooks/useToast';
import type { Agent } from '../../../stores/agentStore';
import { useAgentStore } from '../../../stores/agentStore';
import { useSessionHistoryStore } from '../../../stores/sessionHistoryStore';
import {
  useSessionStreamingStore,
  type LiveStreamEntry,
  type SessionLiveStreamMap,
} from '../../../stores/sessionStreamingStore';
import { ensureAskPrefix } from '../../../utils/messagePrefix';
import {
  ExamplePhraseWithTags,
  filterExamplePhrasesByTags,
  normalizeExamplePhraseList,
  examplePhrasesToStrings,
} from '../../../utils/examplePhraseUtils';
import { resolveSessionAssetSrc, buildSessionAssetUrl } from '../../../utils/sessionAssetUtils';
import { ensureRemoteAgentContext, getApiUrl } from '../../../config/api';
import { dedupeSessionToolExecutions } from '../../../utils/toolExecutionUtils';
import { ENABLE_SESSION_DEBUG_LOGS, sessionDebugLog } from '../../../utils/debugFlags';
import { resolveTerminalTitle } from './terminalTitle';

const ENABLE_TERMINAL_STREAM_CONTROLLER_LOGS = false;
const VIDEO_ASSET_REGEX = /\.(mp4|mov|m4v|webm|mkv|avi)$/i;

const isTerminalLiveStreamEvent = (event: LiveStreamEvent | null | undefined): boolean => {
  if (!event) {
    return false;
  }
  const type = typeof event.type === 'string' ? event.type.toLowerCase() : '';
  if (type.includes('terminal_stream')) {
    return true;
  }
  const streamId = typeof event.streamId === 'string' ? event.streamId.toLowerCase() : '';
  if (streamId.includes('terminal')) {
    return true;
  }
  const mediaMetadata =
    event.media && typeof event.media === 'object' && 'metadata' in event.media
      ? ((event.media as { metadata?: Record<string, unknown> | null }).metadata ?? null)
      : null;
  if (mediaMetadata && typeof mediaMetadata === 'object') {
    const metaStreamSubtype = (mediaMetadata as Record<string, unknown>).streamSubtype;
    if (
      typeof metaStreamSubtype === 'string' &&
      metaStreamSubtype.toLowerCase().includes('terminal')
    ) {
      return true;
    }
    if ((mediaMetadata as Record<string, unknown>).isTerminalStream === true) {
      return true;
    }
  }
  return false;
};

const terminalControllerLog = (...args: unknown[]): void => {
  if (ENABLE_TERMINAL_STREAM_CONTROLLER_LOGS) {
    console.log('[ChatDialogController]', ...args);
  }
};

const sanitizeTerminalStreamId = (value: string): string => value.replace(/[^a-zA-Z0-9_-]+/g, '_');

const canonicalTerminalId = (value: string | null | undefined): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }
  // Strip 'terminal-' prefix to avoid double-prefixing (backend generates IDs as 'terminal-UUID')
  const stripped = trimmed.replace(/^terminal[-_:]?/i, '');
  const resolved = stripped && stripped.length > 0 ? stripped : trimmed;
  const sanitized = sanitizeTerminalStreamId(resolved);
  return sanitized.length > 0 ? sanitized : null;
};

const VIDEO_PATH_REGEX = /\.(mp4|mov|m4v|webm|mkv|avi)$/i;
const isVideoAssetPath = (value?: string | null): boolean =>
  typeof value === 'string' && VIDEO_PATH_REGEX.test(value.trim());

const STREAM_URL_KEYS = [
  'url',
  'pageUrl',
  'currentUrl',
  'href',
  'location',
  'lastUrl',
  'initialUrl',
  'canonicalUrl',
];

const coerceSnapshotUrl = (value: unknown): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }
  return /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed) ? trimmed : null;
};

const extractUrlFromSnapshotRecord = (record?: Record<string, unknown> | null): string | null => {
  if (!record) {
    return null;
  }
  for (const key of STREAM_URL_KEYS) {
    const candidate = coerceSnapshotUrl(record[key]);
    if (candidate) {
      return candidate;
    }
  }

  const pageOverview =
    record.pageOverview && typeof record.pageOverview === 'object'
      ? (record.pageOverview as Record<string, unknown>)
      : null;
  if (
    pageOverview &&
    pageOverview.page &&
    typeof pageOverview.page === 'object' &&
    pageOverview.page !== null
  ) {
    const candidate = coerceSnapshotUrl((pageOverview.page as Record<string, unknown>).url);
    if (candidate) {
      return candidate;
    }
  }

  if (record.page && typeof record.page === 'object' && record.page !== null) {
    const candidate = coerceSnapshotUrl((record.page as Record<string, unknown>).url);
    if (candidate) {
      return candidate;
    }
  }

  return null;
};

const resolveSnapshotUrl = (
  snapshot: SessionLiveStreamSnapshot,
  mediaMetadata?: Record<string, unknown> | null
): string | null => {
  const snapshotRecord = snapshot as unknown as Record<string, unknown>;
  return (
    extractUrlFromSnapshotRecord(snapshotRecord) ??
    extractUrlFromSnapshotRecord(mediaMetadata ?? null)
  );
};

type StreamMedia =
  | {
      kind: 'image';
      path: string;
      mimeType: string;
      label?: string | null;
      metadata?: Record<string, unknown> | null;
    }
  | {
      kind: 'video';
      path: string;
      mimeType: string;
      label?: string | null;
      metadata?: Record<string, unknown> | null;
    }
  | {
      kind: 'text';
      text: string;
      label?: string | null;
      format?: 'plain' | 'ansi' | 'markdown';
      metadata?: Record<string, unknown> | null;
    };

type StreamEvent = {
  type: string;
  data?: unknown;
  message?: {
    role?: string;
    content?: unknown;
    timestamp?: string | number;
  };
  [key: string]: unknown;
  __serverTiming?: {
    emittedAt?: number;
    sourceTimestamp?: number;
    ingestLagMs?: number;
  };
};

type ToolStreamPayload = {
  id?: string;
  toolName?: string;
  name?: string;
  arguments?: unknown;
  metadata?: Record<string, unknown> | null;
  [key: string]: unknown;
};

type LiveStreamRecordingAsset = {
  src: string;
  thumbnail?: string | null;
  updatedAt?: number;
  durationMs?: number;
};

type LiveStreamRecordingInfo = {
  current?: LiveStreamRecordingAsset | null;
  history?: LiveStreamRecordingAsset[];
  pending?: boolean;
};

type LiveStreamEntryWithRecording = LiveStreamEntry & {
  recording?: LiveStreamRecordingInfo | null;
};

const STREAM_TYPES_REQUIRING_RECORDINGS = new Set<SessionStreamType>(['browser', 'desktop', 'app']);

const streamNeedsRecordingHydration = (entry?: LiveStreamEntry | null): boolean => {
  if (!entry) {
    return false;
  }
  if (!STREAM_TYPES_REQUIRING_RECORDINGS.has(entry.streamType)) {
    return false;
  }
  if (entry.status === 'error') {
    return false;
  }
  // Stream needs recording if it only has text media (no video yet)
  return entry.media.kind === 'text';
};

const sessionHasPendingRecordings = (streams?: SessionLiveStreamMap | null): boolean => {
  if (!streams) {
    return false;
  }
  return Object.values(streams).some(streamNeedsRecordingHydration);
};

const toAgentSummary = (input: Agent | AgentConfig | null | undefined): ChatAgentSummary | null => {
  if (!input) {
    return null;
  }
  const withPicture = input as { picture?: string | null; avatarUrl?: string | null };
  const resolvedPicture =
    typeof withPicture.picture === 'string' && withPicture.picture.trim()
      ? withPicture.picture
      : typeof withPicture.avatarUrl === 'string' && withPicture.avatarUrl.trim()
        ? withPicture.avatarUrl
        : null;
  return {
    id: input.id,
    name: input.name,
    shortDescription: input.shortDescription,
    description: input.description,
    picture: resolvedPicture,
    examplePhrases: input.examplePhrases ?? [],
    version: typeof input.version === 'number' ? input.version : null,
  };
};

const asRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' ? (value as Record<string, unknown>) : null;

const collectMetadataRecords = (...values: unknown[]): Record<string, unknown>[] => {
  const records: Record<string, unknown>[] = [];
  values.forEach(value => {
    const record = asRecord(value);
    if (!record) {
      return;
    }
    records.push(record);
    const nestedData = asRecord(record.data);
    if (nestedData) {
      records.push(nestedData);
    }
    const nestedMetadata = asRecord(record.metadata);
    if (nestedMetadata) {
      records.push(nestedMetadata);
    }
  });
  return records;
};

const stripLeadingRoleLabel = (value: string): string => {
  const trimmed = value.trimStart();
  if (/^(user|assistant):/i.test(trimmed)) {
    return trimmed.slice(trimmed.indexOf(':') + 1).trimStart();
  }
  return trimmed;
};

const stripSystemPromptPrefix = (content: string): string => {
  if (typeof content !== 'string') {
    return content;
  }

  const trimmed = content.trimStart();
  const hasSystemPrefix = trimmed.toLowerCase().startsWith('system:');
  if (!hasSystemPrefix) {
    return stripLeadingRoleLabel(trimmed);
  }

  const normalized = trimmed.replace(/\r\n/g, '\n');
  const afterLabel = normalized.slice(normalized.indexOf(':') + 1).trimStart();
  if (!afterLabel) {
    return '';
  }

  const doubleGap = afterLabel.indexOf('\n\n');
  if (doubleGap !== -1) {
    const remainder = afterLabel.slice(doubleGap + 2).trimStart();
    if (remainder.length > 0) {
      return stripLeadingRoleLabel(remainder);
    }
  }

  const firstBreak = afterLabel.indexOf('\n');
  if (firstBreak !== -1) {
    const remainder = afterLabel.slice(firstBreak + 1).trimStart();
    if (remainder.length > 0) {
      return stripLeadingRoleLabel(remainder);
    }
  }

  return stripLeadingRoleLabel(afterLabel);
};

const sanitizeConversationUserMessages = (
  conversation: SessionConversation
): SessionConversation => {
  if (!conversation?.messages || conversation.messages.length === 0) {
    return conversation;
  }

  let mutated = false;
  const sanitizedMessages = conversation.messages.map(message => {
    if (message.role === 'user' && typeof message.content === 'string') {
      const sanitized = stripSystemPromptPrefix(message.content);
      if (sanitized !== message.content) {
        mutated = true;
        return {
          ...message,
          content: sanitized,
        };
      }
    }
    return message;
  });

  if (!mutated) {
    return conversation;
  }

  return {
    ...conversation,
    messages: sanitizedMessages,
  };
};

type SessionEvent =
  | {
      kind: 'message';
      timestamp: Date;
      message: SessionMessage;
    }
  | {
      kind: 'tool_start';
      timestamp: Date;
      payload: ToolStreamPayload;
    }
  | {
      kind: 'tool_result';
      timestamp: Date;
      payload: ToolStreamPayload;
      phase: 'complete' | 'error';
      result?: unknown;
      errorText?: string;
    }
  | {
      kind: 'tool_snapshot';
      timestamp: Date;
      record: ToolExecutionRecord;
    }
  | {
      kind: 'paused_action';
      timestamp: Date;
      action: SessionPausedAction;
    }
  | {
      kind: 'paused_action_resolved';
      timestamp: Date;
      action: SessionPausedAction;
    }
  | {
      kind: 'stream';
      timestamp: Date;
      streamType: SessionStreamType;
      eventType: string;
      data: any;
    };

type SessionContextSnapshot = {
  sessionId: string;
  agentId: string;
  agentName: string;
  sessionPath: string;
  startTime: Date;
  metadata: SessionConversation['metadata'];
  title?: string;
  liveStreamSnapshots?: Record<string, SessionLiveStreamSnapshot>;
};

const ensureDate = (value: Date | string | number): Date => {
  if (value instanceof Date) {
    return value;
  }
  if (typeof value === 'number') {
    return new Date(value);
  }
  if (typeof value === 'string') {
    const parsed = new Date(value);
    if (!Number.isNaN(parsed.getTime())) {
      return parsed;
    }
  }
  return new Date();
};

const isConversationMessageHidden = (message: SessionMessage | undefined | null): boolean => {
  if (!message) {
    return false;
  }
  return message.hidden === true;
};

const conversationToEvents = (conversation: SessionConversation): SessionEvent[] => {
  const events: SessionEvent[] = [];
  (conversation.messages ?? []).forEach(message => {
    if (isConversationMessageHidden(message)) {
      return;
    }
    events.push({
      kind: 'message',
      timestamp: ensureDate(message.timestamp),
      message: {
        ...message,
        timestamp: ensureDate(message.timestamp),
      },
    });
  });

  (conversation.toolExecutions ?? []).forEach(record => {
    events.push({
      kind: 'tool_snapshot',
      timestamp: ensureDate(record.timestamp),
      record: {
        ...record,
        timestamp: ensureDate(record.timestamp),
      },
    });
  });

  if (conversation.pausedAction) {
    events.push({
      kind: 'paused_action',
      timestamp: ensureDate(conversation.pausedAction.createdAt),
      action: conversation.pausedAction,
    });
    if (conversation.pausedAction.updatedAt) {
      events.push({
        kind: 'paused_action_resolved',
        timestamp: ensureDate(conversation.pausedAction.updatedAt),
        action: {
          ...conversation.pausedAction,
          status: conversation.pausedAction.status,
        },
      });
    }
  }

  return events.sort((a, b) => a.timestamp.getTime() - b.timestamp.getTime());
};

const CLIENT_MESSAGE_ID_KEY = '__clientMessageId';

const ensureClientMessageId = (message: SessionMessage): string => {
  const existing = (message as any)[CLIENT_MESSAGE_ID_KEY];
  if (typeof existing === 'string' && existing.length > 0) {
    return existing;
  }
  const id = `client-msg:${Date.now()}:${Math.random().toString(36).slice(2, 10)}`;
  (message as any)[CLIENT_MESSAGE_ID_KEY] = id;
  return id;
};

const buildMessageSignature = (message: SessionMessage): string => {
  const content = typeof message.content === 'string' ? message.content.trim() : '';
  return `${message.role}:${content}`;
};

const serializeEvent = (event: StreamEvent): string | null => {
  try {
    return JSON.stringify(event);
  } catch {
    return null;
  }
};

const deriveToolExecutionId = (sessionId: string, payload: ToolStreamPayload): string => {
  const rawId =
    (typeof payload.id === 'string' && payload.id.trim()) ||
    (typeof payload.metadata?.callId === 'string' && payload.metadata.callId.trim()) ||
    (typeof payload.metadata?.id === 'string' && payload.metadata.id.trim()) ||
    (typeof (payload as Record<string, unknown>).callId === 'string'
      ? ((payload as Record<string, unknown>).callId as string).trim()
      : undefined);

  if (rawId && rawId.length > 0) {
    return rawId;
  }

  return `${sessionId}:tool:${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
};

const buildConversationFromEvents = (
  context: SessionContextSnapshot,
  events: SessionEvent[]
): SessionConversation => {
  const messages: SessionMessage[] = [];
  const toolExecutions: ToolExecutionRecord[] = [];
  const toolStarts: Map<string, ToolStreamPayload> = new Map();
  let pausedAction: SessionPausedAction | null = null;
  let lastActivity = context.startTime;
  let title = context.title ?? '';

  events.forEach(event => {
    if (event.timestamp > lastActivity) {
      lastActivity = event.timestamp;
    }

    switch (event.kind) {
      case 'message': {
        messages.push(event.message);
        if (!title && event.message.role === 'user') {
          const trimmed = event.message.content.trim();
          if (trimmed.length > 0) {
            title = trimmed.slice(0, 60);
          }
        }
        break;
      }
      case 'tool_start': {
        if (event.payload) {
          const executionId = deriveToolExecutionId(context.sessionId, event.payload);
          const existingMetadata =
            (event.payload.metadata as Record<string, unknown> | null | undefined) ?? {};
          const normalizedPayload: ToolStreamPayload = {
            ...event.payload,
            id: executionId,
            metadata: {
              ...existingMetadata,
              isExecuting: true,
            },
            timestamp: event.timestamp,
          };
          toolStarts.set(executionId, normalizedPayload);
        }
        break;
      }
      case 'tool_result': {
        let executionId =
          (event.payload?.id as string) ??
          (event.payload?.metadata?.callId as string) ??
          `${context.sessionId}:tool:${Date.now()}`;

        let startKey: string | null = null;
        if (toolStarts.has(executionId)) {
          startKey = executionId;
        } else if (event.payload) {
          const meta = (event.payload.metadata ?? {}) as Record<string, unknown>;
          const metaCallIdRaw =
            typeof meta['callId'] === 'string' ? (meta['callId'] as string).trim() : '';
          const callId = metaCallIdRaw.length > 0 ? metaCallIdRaw : null;
          if (callId) {
            const callMatch = Array.from(toolStarts.entries()).find(([key, payload]) => {
              const payloadMeta =
                (payload.metadata as Record<string, unknown> | null | undefined) ?? {};
              const payloadCallId =
                typeof payloadMeta['callId'] === 'string'
                  ? (payloadMeta['callId'] as string).trim()
                  : null;
              return payloadCallId && payloadCallId === callId;
            });
            if (callMatch) {
              startKey = callMatch[0];
            }
          }

          if (!startKey) {
            const toolName =
              (event.payload.toolName as string) || (event.payload.name as string) || null;
            if (toolName) {
              const nameMatch = Array.from(toolStarts.entries()).find(
                ([, payload]) =>
                  (payload.toolName as string) === toolName || (payload.name as string) === toolName
              );
              if (nameMatch) {
                startKey = nameMatch[0];
              }
            }
          }

          if (!startKey) {
            const firstPending = toolStarts.keys().next();
            if (!firstPending.done) {
              startKey = firstPending.value;
            }
          }
        }

        if (startKey) {
          toolStarts.delete(startKey);
          executionId = startKey;
        }

        const resultRecord =
          event.result && typeof event.result === 'object' && !Array.isArray(event.result)
            ? (event.result as Record<string, unknown>)
            : null;
        const resultIsErrorFlag =
          resultRecord && typeof resultRecord['isError'] === 'boolean'
            ? (resultRecord['isError'] as boolean)
            : false;
        const isResultError =
          event.phase === 'error' || Boolean(event.errorText) || resultIsErrorFlag;

        const baseRecord: ToolExecutionRecord = {
          id: executionId,
          toolName:
            (event.payload?.toolName as string) || (event.payload?.name as string) || 'tool',
          arguments: (event.payload?.arguments as Record<string, any>) ?? {},
          result: event.result ?? null,
          isError: isResultError,
          timestamp: event.timestamp,
          filePath: '',
          metadata: (event.payload?.metadata as Record<string, any>) ?? {},
          requiresApproval:
            event.payload?.requiresApproval === true ||
            (event.payload?.metadata?.requiresApproval as boolean) === true,
          approvalStatus:
            event.payload?.requiresApproval === true
              ? event.phase === 'error'
                ? 'rejected'
                : 'approved'
              : undefined,
        };
        if (event.errorText) {
          baseRecord.metadata = {
            ...(baseRecord.metadata ?? {}),
            errorText: event.errorText,
          };
        }
        baseRecord.metadata = {
          ...(baseRecord.metadata ?? {}),
          isExecuting: false,
        };
        toolExecutions.push(baseRecord);

        // Handle auto-open URLs (e.g., OAuth flows)
        try {
          const resultData =
            event.result && typeof event.result === 'object' && !Array.isArray(event.result)
              ? (event.result as Record<string, unknown>)
              : null;

          // Check for autoOpenUrl in _meta
          const autoOpenUrl =
            resultData?._meta &&
            typeof resultData._meta === 'object' &&
            'autoOpenUrl' in resultData._meta &&
            typeof resultData._meta.autoOpenUrl === 'string'
              ? resultData._meta.autoOpenUrl
              : null;

          if (autoOpenUrl) {
            console.log('🔗 [ChatDialogController] Auto-opening URL:', autoOpenUrl);
            window.open(autoOpenUrl, '_blank');
          } else {
            // Also check content array for resource items with autoOpen flag
            const content = Array.isArray(resultData?.content) ? resultData.content : [];
            for (const item of content) {
              if (
                item &&
                typeof item === 'object' &&
                'type' in item &&
                item.type === 'resource' &&
                'resource' in item &&
                item.resource &&
                typeof item.resource === 'object' &&
                'uri' in item.resource &&
                typeof item.resource.uri === 'string'
              ) {
                const itemMeta =
                  '_meta' in item && item._meta && typeof item._meta === 'object'
                    ? item._meta
                    : null;
                const shouldAutoOpen =
                  itemMeta && 'autoOpen' in itemMeta && itemMeta.autoOpen === true;

                if (shouldAutoOpen) {
                  console.log(
                    '🔗 [ChatDialogController] Auto-opening resource URL:',
                    item.resource.uri
                  );
                  window.open(item.resource.uri, '_blank');
                }
              }
            }
          }
        } catch (autoOpenError) {
          console.error('❌ [ChatDialogController] Error handling auto-open URL:', autoOpenError);
        }

        break;
      }
      case 'tool_snapshot': {
        toolExecutions.push(event.record);
        break;
      }
      case 'paused_action': {
        const action = event.action as SessionPausedAction;
        pausedAction = action;
        if (action.id) {
          const actionId = action.id;
          const createdAt = ensureDate(action.createdAt ?? event.timestamp);
          const existingIndex = toolExecutions.findIndex(
            record => record.id === actionId || record.id.endsWith(actionId)
          );
          if (existingIndex >= 0) {
            toolExecutions[existingIndex] = {
              ...toolExecutions[existingIndex],
              requiresApproval: true,
              approvalStatus: action.status,
            };
          } else {
            toolExecutions.push({
              id: actionId,
              toolName: action.tool?.name ?? 'tool',
              arguments: (action.tool?.arguments as Record<string, any>) ?? {},
              result: null,
              isError: false,
              timestamp: createdAt,
              filePath: '',
              metadata: {},
              requiresApproval: true,
              approvalStatus: action.status,
            });
          }
        }
        break;
      }
      case 'paused_action_resolved': {
        const action = event.action as SessionPausedAction;
        pausedAction = action;
        if (action.id) {
          const actionId = action.id;
          const existingIndex = toolExecutions.findIndex(
            record => record.id === actionId || record.id.endsWith(actionId)
          );
          if (existingIndex >= 0) {
            toolExecutions[existingIndex] = {
              ...toolExecutions[existingIndex],
              requiresApproval: true,
              approvalStatus: action.status,
            };
          }
        }
        break;
      }
      case 'stream': {
        // Streams are handled separately for live visualization; no direct mutation
        break;
      }
      default:
        break;
    }
  });

  // Any tools still in `toolStarts` are pending approval/execution
  toolStarts.forEach((payload, id) => {
    const toolName = (payload.toolName as string) || (payload.name as string) || 'tool';
    const pendingRecord: ToolExecutionRecord = {
      id,
      toolName,
      arguments: (payload.arguments as Record<string, any>) ?? {},
      result: null,
      isError: false,
      timestamp: ensureDate(
        (payload.timestamp as Date | string | number | undefined) ?? lastActivity
      ),
      filePath: '',
      metadata: {
        ...(((payload.metadata as Record<string, any>) ?? {}) as Record<string, any>),
        isExecuting: true,
      },
      requiresApproval:
        payload.requiresApproval === true ||
        (payload.metadata?.requiresApproval as boolean) === true,
      approvalStatus: payload.requiresApproval === true ? 'pending' : undefined,
    };
    toolExecutions.push(pendingRecord);
  });

  const pendingActionStatus: 'pending' | 'approved' | 'rejected' | undefined = pausedAction
    ? (pausedAction as any).status
    : undefined;

  const hasPendingApproval =
    pendingActionStatus === 'pending' ||
    toolExecutions.some(record => record.requiresApproval && record.approvalStatus === 'pending');

  const metadata: SessionConversation['metadata'] = {
    ...context.metadata,
    totalToolCalls: toolExecutions.length,
    hasPendingApproval,
  };

  const displayTitle =
    title && title.trim().length > 0 ? title.trim() : (context.title ?? 'Session');

  return {
    id: context.sessionId,
    agentId: context.agentId,
    agentName: context.agentName,
    sessionPath: context.sessionPath,
    startTime: context.startTime,
    lastActivity,
    title: displayTitle,
    messages,
    toolExecutions,
    pausedAction,
    metadata,
    liveStreamSnapshots: context.liveStreamSnapshots,
  };
};

const inferMimeTypeFromFormat = (format?: string | null, src?: string): string => {
  if (typeof format === 'string' && format.length > 0) {
    const normalized = format.toLowerCase();
    if (normalized.includes('jpg') || normalized.includes('jpeg')) {
      return 'image/jpeg';
    }
    if (normalized.includes('webp')) {
      return 'image/webp';
    }
    if (normalized.includes('png')) {
      return 'image/png';
    }
  }

  if (typeof src === 'string') {
    const normalizedSrc = src.split('?')[0]?.toLowerCase() ?? '';
    if (normalizedSrc.endsWith('.jpg') || normalizedSrc.endsWith('.jpeg')) {
      return 'image/jpeg';
    }
    if (normalizedSrc.endsWith('.webp')) {
      return 'image/webp';
    }
    if (normalizedSrc.endsWith('.png')) {
      return 'image/png';
    }
  }

  return 'image/png';
};

const deriveSessionAssetCandidate = (value: string): string | undefined => {
  if (typeof value !== 'string' || value.length === 0) {
    return undefined;
  }

  let pathCandidate = value;
  try {
    if (value.startsWith('file://')) {
      const fileUrl = new URL(value);
      pathCandidate = fileUrl.pathname;
    }
  } catch {
    // ignore URL parsing errors
  }

  const match = pathCandidate.match(/\/\.aglit-ai\/(.+)$/);
  if (!match) {
    return undefined;
  }

  const relative = match[1];
  if (!relative) {
    return undefined;
  }

  const segments = relative.split('/').filter(Boolean);
  if (segments.length < 4 || segments[0] !== 'agents' || segments[2] !== 'sessions') {
    return undefined;
  }

  const agentId = encodeURIComponent(segments[1]);
  const sessionId = encodeURIComponent(segments[3]);
  const remaining = segments.slice(4);
  const encodedRemaining = remaining.map(part => encodeURIComponent(part)).join('/');

  return encodedRemaining
    ? `/session-assets/${agentId}/${sessionId}/${encodedRemaining}`
    : `/session-assets/${agentId}/${sessionId}`;
};

const resolveImageMediaFromMetadata = (
  metadata: Record<string, unknown> | null | undefined,
  result: unknown
): { media: StreamMedia; title?: string } | null => {
  const resultRecord = asRecord(result);
  const resultMeta = resultRecord ? asRecord(resultRecord._meta) : null;

  const records = collectMetadataRecords(metadata, resultRecord, resultMeta);
  if (records.length === 0) {
    return null;
  }

  const candidateKeys = [
    'sessionAssetUri',
    'fileUri',
    'outputPath',
    'hostScreenshotPath',
    'screenshotPath',
    'latestScreenshot',
    'uri',
  ];

  const candidates: string[] = [];
  records.forEach(record => {
    candidateKeys.forEach(key => {
      const value = record[key as keyof typeof record];
      if (typeof value === 'string' && value.trim().length > 0) {
        candidates.push(value.trim());
      }
    });
  });

  if (candidates.length === 0) {
    return null;
  }

  const expandedCandidates = [...candidates];
  candidates.forEach(candidate => {
    const derived = deriveSessionAssetCandidate(candidate);
    if (derived) {
      expandedCandidates.unshift(derived);
    }
  });

  const resolvedSrc = resolveSessionAssetSrc(expandedCandidates);
  if (!resolvedSrc) {
    return null;
  }

  const formatCandidate = records
    .map(record => record.format)
    .find(value => typeof value === 'string') as string | undefined;

  const labelCandidate =
    (records.find(record => typeof record.appName === 'string')?.appName as string | undefined) ??
    (records.find(record => typeof record.windowTitle === 'string')?.windowTitle as
      | string
      | undefined) ??
    (records.find(record => typeof record.label === 'string')?.label as string | undefined);

  const metadataRecord =
    records.find(
      record =>
        typeof record.sessionAssetUri === 'string' ||
        typeof record.screenshotPath === 'string' ||
        typeof record.outputPath === 'string'
    ) ?? records[0];

  return {
    media: {
      kind: 'image',
      path: resolvedSrc,
      mimeType: inferMimeTypeFromFormat(formatCandidate, resolvedSrc),
      label: labelCandidate ?? null,
      metadata: (metadataRecord as Record<string, any>) ?? null,
    },
    title: labelCandidate,
  };
};

const snapshotMediaToLiveStreamMedia = (
  snapshot: SessionLiveStreamSnapshot['media']
): LiveStreamEntry['media'] | null => {
  if (!snapshot) {
    return null;
  }

  if (snapshot.kind === 'text') {
    return {
      kind: 'text',
      text: snapshot.text,
      format:
        snapshot.format === 'ansi' || snapshot.format === 'markdown' ? snapshot.format : 'plain',
      metadata: snapshot.metadata ?? null,
    };
  }

  if (snapshot.kind === 'image' || snapshot.kind === 'video') {
    const candidates: string[] = [];
    if (typeof snapshot.localPath === 'string' && snapshot.localPath.trim().length > 0) {
      candidates.push(snapshot.localPath.trim());
    }
    if (typeof snapshot.path === 'string' && snapshot.path.trim().length > 0) {
      candidates.push(snapshot.path.trim());
    }

    const resolvedSrc =
      candidates.length > 0 ? (resolveSessionAssetSrc(candidates) ?? candidates[0]) : null;

    if (!resolvedSrc) {
      return {
        kind: 'text',
        text: snapshot.kind === 'video' ? 'Video stream unavailable.' : 'Image stream unavailable.',
        format: 'plain',
        metadata: snapshot.metadata ?? null,
      };
    }

    return {
      kind: snapshot.kind,
      path: resolvedSrc,
      mimeType: snapshot.mimeType || (snapshot.kind === 'video' ? 'video/mp4' : 'image/png'),
      metadata: snapshot.metadata ?? null,
    };
  }

  return null;
};

type RecordingAsset = NonNullable<LiveStreamRecordingInfo['current']>;

const normalizeSnapshotRecordingAsset = (value: unknown): RecordingAsset | null => {
  if (!value || typeof value !== 'object') {
    return null;
  }
  const record = value as Record<string, unknown>;
  const src =
    typeof record.src === 'string'
      ? record.src.trim()
      : typeof record.recordingPath === 'string'
        ? record.recordingPath.trim()
        : '';
  if (!src) {
    return null;
  }
  const asset: RecordingAsset = {
    src,
    thumbnail:
      typeof record.thumbnail === 'string'
        ? record.thumbnail
        : typeof record.thumbnailPath === 'string'
          ? record.thumbnailPath
          : null,
    updatedAt: typeof record.updatedAt === 'number' ? record.updatedAt : undefined,
    durationMs:
      typeof record.durationMs === 'number'
        ? record.durationMs
        : typeof record.durationSeconds === 'number'
          ? (record.durationSeconds as number) * 1000
          : undefined,
  };
  return asset;
};

const dedupeRecordingAssets = (assets: RecordingAsset[]): RecordingAsset[] => {
  const seen = new Set<string>();
  const results: RecordingAsset[] = [];
  for (const asset of assets) {
    if (!asset || seen.has(asset.src)) {
      continue;
    }
    seen.add(asset.src);
    results.push(asset);
  }
  return results;
};

const snapshotRecordingToLiveRecording = (
  recording: SessionLiveStreamSnapshot['recording'] | null | undefined
): LiveStreamRecordingInfo | null => {
  if (!recording || typeof recording !== 'object') {
    return null;
  }
  const current = normalizeSnapshotRecordingAsset(
    'current' in recording ? (recording.current ?? null) : recording
  );
  const historySource =
    'history' in recording && Array.isArray(recording.history) ? recording.history : [];
  const historyAssets = dedupeRecordingAssets(
    historySource
      .map(asset => normalizeSnapshotRecordingAsset(asset))
      .filter((asset): asset is RecordingAsset => Boolean(asset))
  ).filter(asset => !current || asset.src !== current.src);
  const pendingValue =
    'pending' in recording ? (recording as Record<string, unknown>).pending : undefined;
  const pending =
    pendingValue === true ||
    (typeof pendingValue === 'string' && pendingValue.toLowerCase() === 'true');
  if (!current && historyAssets.length === 0 && !pending) {
    return null;
  }
  return {
    current: current ?? null,
    history: historyAssets.length > 0 ? historyAssets : undefined,
    pending: pending ? true : undefined,
  };
};

const snapshotToLiveStreamEntry = (
  snapshot: SessionLiveStreamSnapshot,
  sessionId?: string | null,
  options?: { assumeFinalized?: boolean }
): LiveStreamEntry | null => {
  let media = snapshotMediaToLiveStreamMedia(snapshot.media);
  if (!media) {
    const snapshotRecord = snapshot as unknown as Record<string, unknown>;
    const fallbackCandidates: Array<string | null | undefined> = [
      snapshotRecord?.previewFramePath as string | null | undefined,
      snapshotRecord?.thumbnailPath as string | null | undefined,
      (snapshotRecord?.recording as { current?: { src?: string | null } } | null | undefined)
        ?.current?.src,
    ];
    const fallbackPath = fallbackCandidates.find(
      value => typeof value === 'string' && value.trim().length > 0
    ) as string | undefined;
    if (fallbackPath) {
      const mimeType =
        fallbackPath.toLowerCase().endsWith('.webm') || fallbackPath.toLowerCase().endsWith('.mp4')
          ? 'video/webm'
          : inferImageMimeType(fallbackPath);
      media = {
        kind: mimeType.startsWith('video/') ? 'video' : 'image',
        path: resolveSessionAssetSrc([fallbackPath]) ?? fallbackPath,
        mimeType,
        metadata: snapshot.media?.metadata ?? null,
      } as unknown as StreamMedia;
    }
  }
  if (!media) {
    return null;
  }

  const updatedAt =
    typeof snapshot.updatedAt === 'string' && snapshot.updatedAt
      ? new Date(snapshot.updatedAt).getTime()
      : Date.now();
  const createdAt = updatedAt;

  const mediaMetadata =
    media && typeof media === 'object' && 'metadata' in media
      ? ((media as { metadata?: Record<string, unknown> | null }).metadata ?? null)
      : null;
  const snapshotUrl = resolveSnapshotUrl(snapshot, mediaMetadata);

  const metadataRecord = mediaMetadata as
    | (Record<string, unknown> & {
        isTerminalStream?: unknown;
        streamSubtype?: unknown;
      })
    | null;
  const metadataStreamSubtype =
    metadataRecord && typeof metadataRecord?.streamSubtype === 'string'
      ? (metadataRecord.streamSubtype as string)
      : null;
  const metadataIndicatesTerminal =
    Boolean(metadataRecord && metadataRecord?.isTerminalStream === true) ||
    Boolean(metadataStreamSubtype && metadataStreamSubtype.toLowerCase().includes('terminal'));

  const baseStreamId =
    typeof snapshot.streamId === 'string' && snapshot.streamId.trim().length > 0
      ? snapshot.streamId.trim()
      : '';
  const normalizedStreamType =
    typeof snapshot.streamType === 'string' ? snapshot.streamType.toLowerCase() : '';
  const streamIdSegments = baseStreamId.toLowerCase().split(':').filter(Boolean);
  const streamIdIndicatesTerminal = streamIdSegments.some(
    segment =>
      segment === 'terminal' || segment.startsWith('terminal_') || segment.startsWith('terminal-')
  );
  const looksTerminal =
    normalizedStreamType === 'terminal' || streamIdIndicatesTerminal || metadataIndicatesTerminal;
  const canonicalTerminalSuffix = looksTerminal ? canonicalTerminalId(baseStreamId) : null;
  let resolvedStreamId = baseStreamId;

  let terminalMetadata: Record<string, unknown> | null = null;

  if (looksTerminal) {
    const baseMetadata =
      mediaMetadata && typeof mediaMetadata === 'object'
        ? { ...(mediaMetadata as Record<string, unknown>) }
        : {};

    if (typeof baseMetadata.streamSubtype !== 'string') {
      baseMetadata.streamSubtype = 'terminal_log';
    }

    baseMetadata.isTerminalStream = true;

    terminalMetadata = Object.keys(baseMetadata).length > 0 ? baseMetadata : null;
  }

  // streamType should always be set by backend - if missing, this is a bug
  if (!snapshot.streamType) {
    console.error(
      `[snapshotToLiveStreamEntry] Missing streamType for stream ${snapshot.streamId} - skipping`
    );
    return null;
  }

  let streamType = snapshot.streamType as SessionStreamType;

  if (looksTerminal && streamType !== 'terminal') {
    // Override to terminal if strong indicators
    streamType = 'terminal';
  }

  const terminalTitle = resolveTerminalTitle(
    canonicalTerminalSuffix,
    typeof terminalMetadata?.terminalStreamId === 'string'
      ? (terminalMetadata.terminalStreamId as string)
      : null
  );

  // Derive title from stream type and metadata
  const deriveStreamTitle = (): string => {
    if (looksTerminal || streamType === 'terminal') {
      return terminalTitle;
    }
    if (streamType === 'browser') {
      return 'Browser';
    }
    if (streamType === 'app') {
      const appName =
        mediaMetadata && typeof (mediaMetadata as Record<string, unknown>).appName === 'string'
          ? ((mediaMetadata as Record<string, unknown>).appName as string)
          : null;
      const windowTitle =
        mediaMetadata && typeof (mediaMetadata as Record<string, unknown>).windowTitle === 'string'
          ? ((mediaMetadata as Record<string, unknown>).windowTitle as string)
          : null;
      if (appName && windowTitle) {
        return `${appName}: ${windowTitle}`;
      }
      return appName ?? windowTitle ?? 'App';
    }
    if (streamType === 'desktop') {
      const displayId =
        mediaMetadata && typeof (mediaMetadata as Record<string, unknown>).displayId === 'string'
          ? ((mediaMetadata as Record<string, unknown>).displayId as string)
          : null;
      return displayId ? `Desktop (${displayId})` : 'Desktop';
    }
    if (streamType === 'file') {
      const filePath =
        mediaMetadata && typeof (mediaMetadata as Record<string, unknown>).filePath === 'string'
          ? ((mediaMetadata as Record<string, unknown>).filePath as string)
          : null;
      if (filePath) {
        const parts = filePath.split('/');
        return parts[parts.length - 1] || 'File';
      }
      return 'File';
    }
    return 'Live Stream';
  };

  const title = deriveStreamTitle();

  const rawStatus = typeof snapshot.status === 'string' ? snapshot.status : 'ended';
  let normalizedStatus: LiveStreamEntry['status'] =
    rawStatus === 'running'
      ? 'running'
      : rawStatus === 'error'
        ? 'error'
        : rawStatus === 'ended'
          ? 'ended'
          : 'ended';
  if (options?.assumeFinalized && normalizedStatus === 'running') {
    normalizedStatus = 'ended';
  }

  const normalizedMedia =
    looksTerminal && media.kind === 'text'
      ? {
          ...media,
          label: media.label && media.label.trim().length > 0 ? media.label : terminalTitle,
          format: 'ansi' as const,
          text: typeof media.text === 'string' ? media.text : '',
          metadata: terminalMetadata ?? media.metadata ?? null,
        }
      : looksTerminal && terminalMetadata
        ? {
            ...media,
            metadata: terminalMetadata,
          }
        : media;

  const isComplete = normalizedStatus === 'ended';
  const isIncomplete = !isComplete;
  const streamLabel = title; // Use the derived title

  let finalMedia: LiveStreamEntry['media'] =
    streamType === 'browser' && normalizedMedia.kind === 'image' && isIncomplete
      ? {
          kind: 'text',
          text: 'Connecting to browser stream…',
          label: streamLabel,
          format: 'plain',
          metadata: normalizedMedia.metadata ?? null,
        }
      : (streamType === 'app' || streamType === 'desktop') &&
          normalizedMedia.kind === 'image' &&
          isIncomplete
        ? {
            kind: 'text',
            text: 'Connecting to app stream…',
            label: streamLabel,
            format: 'plain',
            metadata: normalizedMedia.metadata ?? null,
          }
        : normalizedMedia;

  const errorMedia: LiveStreamEntry['media'] = {
    kind: 'text',
    text:
      streamType === 'browser'
        ? 'Browser recording unavailable. Screen recording may have failed or permissions are missing.'
        : 'App recording unavailable. Screen recording may have failed or permissions are missing.',
    label: streamLabel,
    format: 'plain',
    metadata: {
      ...(finalMedia.metadata ?? null),
      recordingMissing: true,
    },
  };

  const recordingCandidates: string[] = [];
  const thumbnailCandidates: string[] = [];
  const recordingInfo = snapshotRecordingToLiveRecording(snapshot.recording);

  const pushCandidate = (value: unknown, target: string[]) => {
    if (typeof value !== 'string') {
      return;
    }
    const trimmed = value.trim();
    if (trimmed.length > 0) {
      target.push(trimmed);
    }
  };

  if (snapshot.media.kind === 'video') {
    pushCandidate(snapshot.media.localPath, recordingCandidates);
    pushCandidate(snapshot.media.path, recordingCandidates);
  }

  if (recordingInfo?.current?.src) {
    pushCandidate(recordingInfo.current.src, recordingCandidates);
  }
  if (recordingInfo?.current?.thumbnail) {
    pushCandidate(recordingInfo.current.thumbnail, thumbnailCandidates);
  }
  if (recordingInfo?.history) {
    for (const asset of recordingInfo.history) {
      pushCandidate(asset.src, recordingCandidates);
      if (asset.thumbnail) {
        pushCandidate(asset.thumbnail, thumbnailCandidates);
      }
    }
  }

  pushCandidate(snapshot.recordingPath, recordingCandidates);
  pushCandidate(snapshot.thumbnailPath, thumbnailCandidates);

  const metadataRecordingPath =
    mediaMetadata && typeof mediaMetadata === 'object' && mediaMetadata
      ? typeof (mediaMetadata as Record<string, unknown>).recordingPath === 'string'
        ? ((mediaMetadata as Record<string, unknown>).recordingPath as string)
        : typeof (mediaMetadata as Record<string, unknown>).hostRecordingPath === 'string'
          ? ((mediaMetadata as Record<string, unknown>).hostRecordingPath as string)
          : null
      : null;

  pushCandidate(metadataRecordingPath, recordingCandidates);
  const metadataThumbnailPath =
    mediaMetadata && typeof mediaMetadata === 'object' && mediaMetadata
      ? typeof (mediaMetadata as Record<string, unknown>).thumbnailPath === 'string'
        ? ((mediaMetadata as Record<string, unknown>).thumbnailPath as string)
        : typeof (mediaMetadata as Record<string, unknown>).thumbnail === 'string'
          ? ((mediaMetadata as Record<string, unknown>).thumbnail as string)
          : null
      : null;
  pushCandidate(metadataThumbnailPath, thumbnailCandidates);

  const resolvedRecordingSrc =
    recordingCandidates.length > 0
      ? (resolveSessionAssetSrc(recordingCandidates) ?? recordingCandidates[0])
      : null;
  const resolvedThumbnailSrc =
    thumbnailCandidates.length > 0
      ? (resolveSessionAssetSrc(thumbnailCandidates) ?? thumbnailCandidates[0])
      : null;

  const resolvedRecordingPath: string | null = recordingInfo?.current?.src ?? resolvedRecordingSrc;
  const resolvedThumbnailPath: string | null =
    recordingInfo?.current?.thumbnail ?? resolvedThumbnailSrc;

  if (
    resolvedRecordingPath &&
    (streamType === 'browser' || streamType === 'app' || streamType === 'desktop')
  ) {
    const currentMetadata =
      finalMedia && typeof finalMedia === 'object' && 'metadata' in finalMedia
        ? ((finalMedia as { metadata?: Record<string, unknown> | null }).metadata ?? null)
        : null;
    const mergedMetadata = currentMetadata ? { ...currentMetadata } : {};
    mergedMetadata.recordingPath = resolvedRecordingPath;
    if (resolvedThumbnailPath && !mergedMetadata.thumbnailPath) {
      mergedMetadata.thumbnailPath = resolvedThumbnailPath;
    }
    const isVideoRecording = VIDEO_ASSET_REGEX.test(resolvedRecordingPath.toLowerCase());
    const targetKind: StreamMedia['kind'] = isVideoRecording ? 'video' : 'image';
    const targetMime = isVideoRecording
      ? inferVideoMimeType(resolvedRecordingPath)
      : inferImageMimeType(resolvedRecordingPath);

    if (finalMedia.kind !== targetKind) {
      finalMedia = {
        kind: targetKind,
        path: resolvedRecordingPath,
        mimeType: targetMime,
        label: finalMedia.label ?? streamLabel,
        metadata: Object.keys(mergedMetadata).length > 0 ? mergedMetadata : null,
      };
    } else {
      finalMedia = {
        ...finalMedia,
        metadata: Object.keys(mergedMetadata).length > 0 ? mergedMetadata : null,
      };
    }
  }

  const isReplayableStream =
    streamType === 'browser' || streamType === 'app' || streamType === 'desktop';
  const replayMissing =
    isReplayableStream &&
    isComplete &&
    finalMedia.kind !== 'video' &&
    finalMedia.kind !== 'image' &&
    finalMedia.kind !== 'text';

  if (!resolvedStreamId) {
    const snapshotKind =
      typeof snapshot.media?.kind === 'string' && snapshot.media.kind.trim().length > 0
        ? snapshot.media.kind.trim()
        : 'stream';
    resolvedStreamId = `${streamType}:${snapshotKind}:${Date.now()}:${Math.random()
      .toString(36)
      .slice(2, 8)}`;
  }

  return {
    streamId: resolvedStreamId,
    sessionId: sessionId ?? undefined,
    title,
    media: replayMissing ? errorMedia : finalMedia,
    streamType,
    createdAt,
    updatedAt,
    activityUpdatedAt: updatedAt,
    status: replayMissing && normalizedStatus === 'ended' ? 'error' : normalizedStatus,
    recordingPath: resolvedRecordingPath ?? undefined,
    thumbnailPath: resolvedThumbnailPath ?? undefined,
    recording: recordingInfo ?? undefined,
    fileHistory:
      Array.isArray(snapshot.fileHistory) && snapshot.fileHistory.length > 0
        ? snapshot.fileHistory
        : undefined,
    url: snapshotUrl ?? undefined,
  } as LiveStreamEntryWithRecording | LiveStreamEntry;
};

const inferVideoMimeType = (value: string): string => {
  const normalized = value.toLowerCase();
  if (normalized.endsWith('.webm')) return 'video/webm';
  if (normalized.endsWith('.mov')) return 'video/quicktime';
  if (normalized.endsWith('.m4v')) return 'video/x-m4v';
  if (normalized.endsWith('.avi')) return 'video/x-msvideo';
  if (normalized.endsWith('.mkv')) return 'video/x-matroska';
  return 'video/mp4';
};

const inferImageMimeType = (value: string): string => {
  const normalized = value.toLowerCase();
  if (normalized.endsWith('.jpg') || normalized.endsWith('.jpeg')) return 'image/jpeg';
  if (normalized.endsWith('.webp')) return 'image/webp';
  return 'image/png';
};

const BROWSER_CONSOLE_STREAM_DEFAULT_LABEL = 'Browser Console';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const coerceLabel = (value: unknown): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
};

const humanizeToolIdentifier = (value: unknown): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }
  const cleaned = trimmed
    .replace(/^first[-_]?party[-_]?/i, '')
    .replace(/^1p[-_]?/i, '')
    .replace(/^tool[-_]?/i, '');
  const parts = cleaned.split(/[_-]+/).filter(Boolean);
  if (!parts.length) {
    return null;
  }
  return parts.map(part => part.charAt(0).toUpperCase() + part.slice(1).toLowerCase()).join(' ');
};

const TERMINAL_STREAM_DEFAULT_LABEL = 'Terminal';
const MAX_BROWSER_CONSOLE_BUFFER = 20000;

const COMMAND_KEYWORDS = [
  'terminal',
  'command',
  'shell',
  'bash',
  'powershell',
  'cmd',
  'sh',
  'zsh',
  'exec',
  'python',
  'ls',
  'tree',
];

const ANSI_RESET = '\u001b[0m';
const ANSI_PROMPT = '\u001b[38;5;111m';
const ANSI_DIM = '\u001b[38;5;242m';
const ANSI_ERROR = '\u001b[38;5;203m';
const ANSI_DIR = '\u001b[38;5;75m';
const ANSI_DOTFILE = '\u001b[38;5;102m';
const ANSI_EXEC = '\u001b[38;5;208m';

const sanitizeOutputText = (value: string): string =>
  value
    .replace(/[^\x09\x0a\x0d\x20-\x7e]/g, '')
    .replace(/\u001b\[[0-9;]*[JKmsu]/g, '')
    .trimEnd();

const stylizeFilesystemOutput = (command: string, text: string): string => {
  const normalizedCommand = command.toLowerCase();
  const shouldStyle =
    normalizedCommand.includes('ls') ||
    normalizedCommand.startsWith('dir') ||
    normalizedCommand.includes('tree');

  if (!shouldStyle) {
    return text;
  }

  return text
    .split('\n')
    .map(line => {
      if (!line.trim()) {
        return line;
      }
      if (line.endsWith('/')) {
        return `${ANSI_DIR}${line}${ANSI_RESET}`;
      }
      if (line.startsWith('.')) {
        return `${ANSI_DOTFILE}${line}${ANSI_RESET}`;
      }
      if (/[*@]$/.test(line)) {
        return `${ANSI_EXEC}${line}${ANSI_RESET}`;
      }
      return `${ANSI_DIM}${line}${ANSI_RESET}`;
    })
    .join('\n');
};

const buildStreamId = (sessionId: string, suffix: string) => `${sessionId}:${suffix}`;
const sanitizeStreamKey = (value: string): string =>
  value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'stream';

const sanitizeStreamComponent = (value: string): string => value.replace(/[^a-zA-Z0-9_-]+/g, '_');

const LIVE_STREAM_UPDATE_THROTTLE_MS = 90;

const useSessionLiveStreams = (sessionId: string | null): SessionLiveStreamMap | null => {
  const [liveStreamMap, setLiveStreamMap] = useState<SessionLiveStreamMap | null>(() => {
    if (!sessionId) {
      return null;
    }
    return useSessionStreamingStore.getState().liveStreams[sessionId] ?? null;
  });

  useEffect(() => {
    if (!sessionId) {
      setLiveStreamMap(null);
      return;
    }

    setLiveStreamMap(useSessionStreamingStore.getState().liveStreams[sessionId] ?? null);

    let pendingValue: SessionLiveStreamMap | null = null;
    let timeoutId: ReturnType<typeof setTimeout> | null = null;
    let lastCommit = performance.now();

    const flushPending = () => {
      if (timeoutId !== null) {
        (typeof window !== 'undefined' ? window.clearTimeout : clearTimeout)(timeoutId);
        timeoutId = null;
      }
      if (pendingValue !== null) {
        setLiveStreamMap(pendingValue);
        pendingValue = null;
        lastCommit = performance.now();
      }
    };

    const scheduleFlush = () => {
      if (pendingValue === null) {
        return;
      }
      const now = performance.now();
      const elapsed = now - lastCommit;
      if (elapsed >= LIVE_STREAM_UPDATE_THROTTLE_MS) {
        flushPending();
        return;
      }
      const delay = LIVE_STREAM_UPDATE_THROTTLE_MS - elapsed;
      if (timeoutId !== null) {
        (typeof window !== 'undefined' ? window.clearTimeout : clearTimeout)(timeoutId);
      }
      const schedule = typeof window !== 'undefined' ? window.setTimeout : setTimeout;
      timeoutId = schedule(() => {
        timeoutId = null;
        flushPending();
      }, delay);
    };

    const unsubscribe = useSessionStreamingStore.subscribe(state => {
      pendingValue = state.liveStreams[sessionId] ?? null;
      scheduleFlush();
    });

    return () => {
      unsubscribe();
      if (timeoutId !== null) {
        (typeof window !== 'undefined' ? window.clearTimeout : clearTimeout)(timeoutId);
      }
      if (pendingValue !== null) {
        setLiveStreamMap(pendingValue);
      }
      pendingValue = null;
      timeoutId = null;
    };
  }, [sessionId]);

  return liveStreamMap;
};

const parseEventTimestamp = (value: unknown): Date => {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return new Date(value);
  }
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    if (!Number.isNaN(parsed)) {
      return new Date(parsed);
    }
  }
  return new Date();
};

const shouldStreamToolEvent = (
  toolName?: string | null,
  metadata?: Record<string, unknown> | null | undefined
): boolean => {
  if (metadata && (metadata.disableLiveStream === true || metadata.stream === false)) {
    return false;
  }

  const normalized = typeof toolName === 'string' ? toolName.toLowerCase() : '';
  const rawSource = typeof metadata?.source === 'string' ? metadata.source.toLowerCase() : '';
  const rawProvider = typeof metadata?.provider === 'string' ? metadata.provider.toLowerCase() : '';

  const isTerminalName = normalized.includes('terminal') && !normalized.includes('browser');

  const isTerminalMetadata =
    metadata?.isTerminalStream === true || rawSource === 'terminal' || rawProvider === 'terminal';

  if (!isTerminalMetadata && !isTerminalName) {
    return false;
  }

  const excludedTerminalKeywords = [
    'open_terminal',
    'terminal_open',
    'terminal_focus',
    'terminal_close',
  ];

  if (isTerminalName && excludedTerminalKeywords.some(keyword => normalized.includes(keyword))) {
    return false;
  }

  if (
    normalized.includes('browser') ||
    rawSource.includes('browser') ||
    rawProvider.includes('browser')
  ) {
    return false;
  }

  return true;
};

const summarizeArguments = (args: unknown, toolName?: string): string | null => {
  if (!args) {
    return null;
  }
  if (typeof args === 'string') {
    return sanitizeOutputText(args);
  }
  if (Array.isArray(args)) {
    const segments = args
      .map(entry => {
        if (!entry) return null;
        if (typeof entry === 'string') return entry;
        try {
          return JSON.stringify(entry, null, 2);
        } catch {
          return null;
        }
      })
      .filter((entry): entry is string => Boolean(entry));
    return segments.length > 0 ? sanitizeOutputText(segments.join('\n')) : null;
  }
  if (typeof args === 'object') {
    // For terminal type tool, extract the actual text being typed
    const argsRecord = args as Record<string, unknown>;
    const isTerminalType =
      toolName?.toLowerCase().includes('terminal') ||
      toolName?.toLowerCase().includes('terminal_type');

    if (isTerminalType) {
      const rawCommand =
        typeof argsRecord['command'] === 'string'
          ? (argsRecord['command'] as string)
          : typeof argsRecord['text_to_be_typed'] === 'string'
            ? (argsRecord['text_to_be_typed'] as string)
            : null;

      if (rawCommand && rawCommand.trim()) {
        const displayText =
          typeof argsRecord['command'] === 'string'
            ? rawCommand.trim()
            : rawCommand
                .replace(/\\n/g, '\n')
                .replace(/\\t/g, '\t')
                .replace(/\\r/g, '\r')
                .replace(/\\x([0-9a-fA-F]{2})/g, (_: string, hex: string) =>
                  String.fromCharCode(parseInt(hex, 16))
                )
                .trim();

        if (!displayText) {
          return null;
        }

        const MAX_COMMAND_CHARS = 1000;
        const MAX_COMMAND_LINES = 10;
        const lines = displayText.split('\n');

        if (displayText.length > MAX_COMMAND_CHARS || lines.length > MAX_COMMAND_LINES) {
          const truncatedLines = lines.slice(0, MAX_COMMAND_LINES);
          const truncatedText = truncatedLines.join('\n');
          const remainingLines = lines.length - MAX_COMMAND_LINES;
          const remainingChars = displayText.length - truncatedText.length;

          if (remainingLines > 0) {
            const sizeKB = (remainingChars / 1024).toFixed(1);
            return sanitizeOutputText(
              `${truncatedText}\n... (${remainingLines} more lines, ${sizeKB}KB truncated)`
            );
          }

          const truncated = displayText.slice(0, MAX_COMMAND_CHARS);
          const remaining = displayText.length - MAX_COMMAND_CHARS;
          const sizeKB = (remaining / 1024).toFixed(1);
          return sanitizeOutputText(`${truncated}... (${sizeKB}KB truncated)`);
        }

        return sanitizeOutputText(displayText);
      }
    }

    try {
      return sanitizeOutputText(JSON.stringify(args, null, 2));
    } catch {
      return null;
    }
  }
  return null;
};

const extractToolOutputText = (result: unknown): string | null => {
  if (!result) return null;
  if (typeof result === 'string') return sanitizeOutputText(result);
  if (Array.isArray(result)) {
    const textSegments = result
      .map(entry => {
        if (!entry) return null;
        if (typeof entry === 'string') return entry;
        if (typeof entry === 'object' && typeof entry.text === 'string') {
          return entry.text;
        }
        return null;
      })
      .filter((entry): entry is string => Boolean(entry));
    return textSegments.length > 0 ? sanitizeOutputText(textSegments.join('\n')) : null;
  }
  if (typeof result === 'object') {
    const record = asRecord(result);
    const metaRecord = asRecord(record ? record['_meta'] : undefined);
    const metadataRecord = asRecord(record ? record['metadata'] : undefined);
    const terminalMetaRecord =
      asRecord(metaRecord ? metaRecord['terminal'] : undefined) ||
      asRecord(record ? record['terminal'] : undefined) ||
      asRecord(metadataRecord ? metadataRecord['terminal'] : undefined);

    if (terminalMetaRecord) {
      const rawOutput = terminalMetaRecord['rawOutput'];
      if (typeof rawOutput === 'string') {
        return sanitizeOutputText(rawOutput);
      }
      const output = terminalMetaRecord['output'];
      if (typeof output === 'string') {
        return sanitizeOutputText(output);
      }
    }

    const directOutput = record ? (record['output'] as unknown) : undefined;
    if (typeof directOutput === 'string') {
      return sanitizeOutputText(directOutput);
    }
    const stdout = record ? (record['stdout'] as unknown) : undefined;
    if (typeof stdout === 'string') {
      return sanitizeOutputText(stdout);
    }
  }
  return null;
};

const limitTextLength = (value: string, maxLength = 6000) =>
  value.length <= maxLength ? value : value.slice(value.length - maxLength);

const toStoreLiveStreamMedia = (
  media: StreamMedia | null | undefined
): LiveStreamEntry['media'] | null => {
  if (!media) return null;
  if (media.kind === 'text') {
    return {
      kind: 'text',
      text: media.text,
      label: media.label ?? null,
      format: media.format,
      metadata: media.metadata ?? null,
    };
  }
  return {
    kind: media.kind,
    path: media.path,
    mimeType: media.mimeType,
    label: media.label ?? null,
    metadata: media.metadata ?? null,
  };
};

const buildToolStreamId = (sessionId: string, payload: ToolStreamPayload): string => {
  const metadata = (payload.metadata ?? undefined) as Record<string, unknown> | undefined;
  const toolId =
    (typeof payload.id === 'string' && payload.id) ||
    (metadata && typeof metadata['callId'] === 'string'
      ? (metadata['callId'] as string)
      : undefined) ||
    (typeof payload.toolName === 'string' ? payload.toolName : undefined) ||
    `tool-${Date.now()}`;
  return `${sessionId}:tool:${toolId}`;
};

const getMessageSignature = (messages: SessionConversation['messages']): string => {
  if (!messages || messages.length === 0) {
    return '0';
  }
  const last = messages[messages.length - 1];
  const lastTimestamp =
    last?.timestamp instanceof Date ? last.timestamp.getTime() : Number(new Date(last?.timestamp));
  return `${messages.length}:${messages[0]?.role ?? ''}:${last?.role ?? ''}:${lastTimestamp || 0}`;
};

const conversationsEqual = (
  a: SessionConversation | null | undefined,
  b: SessionConversation | null | undefined
): boolean => {
  if (!a && !b) {
    return true;
  }
  if (!a || !b) {
    return false;
  }
  if (a.id !== b.id) {
    return false;
  }
  const aLast =
    a.lastActivity instanceof Date ? a.lastActivity.getTime() : new Date(a.lastActivity).getTime();
  const bLast =
    b.lastActivity instanceof Date ? b.lastActivity.getTime() : new Date(b.lastActivity).getTime();
  if (Number.isFinite(aLast) && Number.isFinite(bLast) && aLast !== bLast) {
    return false;
  }
  if ((a.toolExecutions?.length ?? 0) !== (b.toolExecutions?.length ?? 0)) {
    return false;
  }
  if ((a.messages?.length ?? 0) !== (b.messages?.length ?? 0)) {
    return false;
  }
  if (getMessageSignature(a.messages) !== getMessageSignature(b.messages)) {
    return false;
  }
  const aPaused = a.pausedAction?.id ?? null;
  const bPaused = b.pausedAction?.id ?? null;
  if (aPaused !== bPaused) {
    return false;
  }
  const aMetadataPending = a.metadata?.hasPendingApproval ?? false;
  const bMetadataPending = b.metadata?.hasPendingApproval ?? false;
  if (aMetadataPending !== bMetadataPending) {
    return false;
  }
  return true;
};

const appendToolStreamUpdate = ({
  sessionId,
  payload,
  phase,
  result,
  errorText,
  updateLiveStream,
  allowTerminalStreaming,
}: {
  sessionId: string;
  payload: ToolStreamPayload;
  phase: 'start' | 'complete' | 'error';
  result?: unknown;
  errorText?: string;
  updateLiveStream: (sessionId: string, entry: LiveStreamEntry | null) => void;
  allowTerminalStreaming?: boolean;
}): { streamId: string; entry: LiveStreamEntry } | null => {
  if (!sessionId || !payload) return null;

  const rawMetadata = (payload.metadata ?? undefined) as Record<string, unknown> | undefined;
  const metadata: Record<string, unknown> =
    rawMetadata && typeof rawMetadata === 'object' ? { ...rawMetadata } : {};
  metadata.isExecuting = phase === 'start';
  payload.metadata = metadata as Record<string, unknown>;
  const resolvedImageMedia = resolveImageMediaFromMetadata(metadata ?? null, result);
  const screenshotMetadataRecord =
    resolvedImageMedia &&
    (resolvedImageMedia.media.kind === 'image' || resolvedImageMedia.media.kind === 'video')
      ? (resolvedImageMedia.media.metadata as Record<string, unknown> | undefined)
      : undefined;
  const derivedScreenshotPath =
    (screenshotMetadataRecord && typeof screenshotMetadataRecord.screenshotPath === 'string'
      ? (screenshotMetadataRecord.screenshotPath as string)
      : undefined) ??
    (screenshotMetadataRecord && typeof screenshotMetadataRecord.sessionAssetUri === 'string'
      ? (screenshotMetadataRecord.sessionAssetUri as string)
      : undefined) ??
    (screenshotMetadataRecord && typeof screenshotMetadataRecord.fileUri === 'string'
      ? (screenshotMetadataRecord.fileUri as string)
      : undefined) ??
    (resolvedImageMedia &&
    (resolvedImageMedia.media.kind === 'image' || resolvedImageMedia.media.kind === 'video') &&
    resolvedImageMedia.media &&
    typeof (resolvedImageMedia.media as any).src === 'string'
      ? ((resolvedImageMedia.media as any).src as string)
      : undefined);

  const toolName =
    (typeof payload.toolName === 'string' && payload.toolName) ||
    (typeof payload.name === 'string' && payload.name) ||
    '';

  const payloadMeta = (payload as any)?._meta ?? undefined;
  const payloadResult = (payload as any)?.result ?? undefined;
  let terminalSessionIdCandidate =
    extractStreamSessionId(
      {
        ...payload,
        metadata,
        _meta: payloadMeta,
        result: payloadResult,
      },
      typeof metadata?.terminalSessionId === 'string'
        ? (metadata.terminalSessionId as string)
        : undefined
    ) ?? null;

  const metadataTerminalIdRaw = (() => {
    const direct = metadata?.terminalSessionId ?? metadata?.terminalId ?? metadata?.terminal_id;
    if (typeof direct === 'string' && direct.trim().length > 0) {
      return direct.trim();
    }
    const argTerminalId =
      typeof (payload as any)?.arguments?.terminalSessionId === 'string'
        ? (payload as any).arguments.terminalSessionId.trim()
        : typeof (payload as any)?.arguments?.terminal_id === 'string'
          ? (payload as any).arguments.terminal_id.trim()
          : typeof (payload as any)?.arguments?.terminalId === 'string'
            ? (payload as any).arguments.terminalId.trim()
            : null;
    return argTerminalId && argTerminalId.length > 0 ? argTerminalId : null;
  })();

  if (
    metadataTerminalIdRaw &&
    (!terminalSessionIdCandidate || terminalSessionIdCandidate === sessionId)
  ) {
    terminalSessionIdCandidate = metadataTerminalIdRaw;
  }

  if (
    typeof terminalSessionIdCandidate === 'string' &&
    terminalSessionIdCandidate.trim().length > 0
  ) {
    const trimmedTerminalId = terminalSessionIdCandidate.trim();
    if (
      typeof metadata.terminalSessionId !== 'string' ||
      !(metadata.terminalSessionId as string).trim()
    ) {
      metadata.terminalSessionId = trimmedTerminalId;
    }
    if (
      typeof metadata.terminalStreamId !== 'string' ||
      !(metadata.terminalStreamId as string).trim()
    ) {
      metadata.terminalStreamId = trimmedTerminalId;
    }
    metadata.isTerminalStream = true;
    payload.metadata = metadata as Record<string, unknown>;
  }

  const canStream = shouldStreamToolEvent(toolName, metadata);
  if (canStream && allowTerminalStreaming === false) {
    return null;
  }

  const metadataStreamIdRaw =
    typeof metadata?.streamId === 'string' && metadata.streamId.trim().length > 0
      ? metadata.streamId.trim()
      : undefined;
  const metadataStreamId = metadataStreamIdRaw
    ? metadataStreamIdRaw.includes(':')
      ? metadataStreamIdRaw
      : `${sessionId}:tool:${sanitizeStreamKey(metadataStreamIdRaw)}`
    : undefined;
  const metadataCallIdRaw =
    typeof metadata?.callId === 'string' && metadata.callId.trim().length > 0
      ? metadata.callId.trim()
      : undefined;
  const metadataCallId = metadataCallIdRaw
    ? metadataCallIdRaw.includes(':')
      ? metadataCallIdRaw
      : `${sessionId}:tool:${sanitizeStreamKey(metadataCallIdRaw)}`
    : undefined;
  const bundleId =
    (typeof metadata?.desktopAppleBundleId === 'string' && metadata.desktopAppleBundleId) ||
    (typeof metadata?.bundleId === 'string' && metadata.bundleId) ||
    (typeof metadata?.appBundleId === 'string' && metadata.appBundleId) ||
    null;
  const appName =
    (typeof metadata?.appName === 'string' && metadata.appName) ||
    (typeof metadata?.application === 'string' && metadata.application) ||
    null;

  // Check for display number in metadata for desktop/screen recording streams
  const displayNumber = metadata?.display || metadata?.displayId || metadata?.screenId;
  const hasDisplayNumber = typeof displayNumber === 'number' || typeof displayNumber === 'string';

  let resolvedStreamId: string | undefined;
  if (!canStream) {
    if (metadataStreamId) {
      resolvedStreamId = metadataStreamId;
    } else if (metadataCallId) {
      resolvedStreamId = metadataCallId;
    } else if (hasDisplayNumber) {
      // Desktop/screen streams should be keyed by display number, not bundleId
      // This allows multiple displays to show as separate streams
      resolvedStreamId = `${sessionId}:desktop:display${displayNumber}`;
    } else if (bundleId) {
      resolvedStreamId = `${sessionId}:app:${sanitizeStreamKey(bundleId)}`;
    } else if (appName) {
      resolvedStreamId = `${sessionId}:app:${sanitizeStreamKey(appName)}`;
    }
  }

  const terminalIdFromPayload =
    typeof terminalSessionIdCandidate === 'string' && terminalSessionIdCandidate.trim().length > 0
      ? terminalSessionIdCandidate.trim()
      : null;

  let streamId = resolvedStreamId ?? buildToolStreamId(sessionId, payload);

  const storeState = useSessionStreamingStore.getState();
  let existing = storeState.liveStreams[sessionId]?.[streamId];

  const existingMetadataEntry =
    existing && existing.media?.kind === 'text' && existing.media.metadata
      ? (existing.media.metadata as Record<string, unknown>)
      : null;
  const existingTerminalSessionId =
    existingMetadataEntry &&
    typeof existingMetadataEntry.terminalSessionId === 'string' &&
    existingMetadataEntry.terminalSessionId.trim().length > 0
      ? (existingMetadataEntry.terminalSessionId as string).trim()
      : null;
  const existingTerminalStreamId =
    existingMetadataEntry &&
    typeof existingMetadataEntry.terminalStreamId === 'string' &&
    existingMetadataEntry.terminalStreamId.trim().length > 0
      ? (existingMetadataEntry.terminalStreamId as string).trim()
      : null;

  if (!terminalSessionIdCandidate && existingTerminalSessionId) {
    terminalSessionIdCandidate = existingTerminalSessionId;
  }

  let createdImageEntry: LiveStreamEntry | null = null;
  if (!canStream) {
    const imageMedia = resolvedImageMedia;
    if (imageMedia) {
      const shouldPersistImageStream =
        (metadata &&
          (metadata['persistLiveStream'] === true ||
            metadata['persistStream'] === true ||
            metadata['persistLivestream'] === true ||
            metadata['keepStream'] === true)) ||
        false;

      if (shouldPersistImageStream) {
        const imageTitleCandidate =
          (typeof imageMedia.title === 'string' && imageMedia.title.trim()) || null;
        const metadataLabel =
          (metadata && typeof metadata.streamLabel === 'string' && metadata.streamLabel.trim()) ||
          null;
        const streamTitle = imageTitleCandidate || metadataLabel || existing?.title || null;

        if (streamTitle) {
          const appToolEventTimestamp = Date.now();
          const imageEntry: LiveStreamEntry = {
            streamId,
            title: streamTitle,
            media: imageMedia.media,
            streamType: 'app',
            createdAt: existing?.createdAt ?? appToolEventTimestamp,
            updatedAt: appToolEventTimestamp,
            // activityUpdatedAt determines stream ordering - update on tool events so stream moves to front
            activityUpdatedAt: appToolEventTimestamp,
            status: phase === 'error' ? 'error' : 'ended',
          };
          // Defer store updates to avoid setState during render warnings
          setTimeout(() => {
            updateLiveStream(sessionId, imageEntry);
          }, 0);
          createdImageEntry = imageEntry;
        }
      } else {
        // Update the app stream with the latest metadata so the image path stays fresh
        const storeState = useSessionStreamingStore.getState();
        // Use the resolved streamId (which includes display number or bundleId)
        // to avoid overwriting separate desktop/app streams
        const existingDesktop = storeState.liveStreams[sessionId]?.[streamId];
        if (existingDesktop) {
          const imageMediaEntry = imageMedia;
          let nextMedia: LiveStreamEntry['media'] = existingDesktop.media;
          if (imageMediaEntry?.media) {
            const incomingMedia = imageMediaEntry.media;
            if (incomingMedia.kind === 'image' || incomingMedia.kind === 'video') {
              nextMedia = {
                ...incomingMedia,
              } as LiveStreamEntry['media'];
            } else if (incomingMedia.kind === 'text') {
              nextMedia = {
                kind: 'text',
                text:
                  incomingMedia.text ??
                  (existingDesktop.media.kind === 'text' ? existingDesktop.media.text : ''),
                label: incomingMedia.label ?? null,
                format: incomingMedia.format,
                metadata: incomingMedia.metadata ?? null,
              };
            }
          }
          // Defer store updates to avoid setState during render warnings
          const desktopToolEventTimestamp = Date.now();
          setTimeout(() => {
            updateLiveStream(sessionId, {
              ...existingDesktop,
              streamId,
              media: nextMedia,
              updatedAt: desktopToolEventTimestamp,
              // activityUpdatedAt determines stream ordering - update on tool events so stream moves to front
              activityUpdatedAt: desktopToolEventTimestamp,
              title: existingDesktop.title,
            });
          }, 0);
        }
      }
    }
  }

  if (!canStream) {
    if (createdImageEntry) {
      return { streamId, entry: createdImageEntry };
    }

    // No streamable media produced; avoid creating a separate stream entry
    return null;
  }

  const isOpenTerminal =
    toolName.toLowerCase().includes('open') && toolName.toLowerCase().includes('terminal');

  const segments: string[] = [];
  const metaTerminal =
    payloadMeta && typeof payloadMeta === 'object'
      ? (payloadMeta.terminal as Record<string, unknown> | undefined)
      : undefined;

  const metaTerminalSessionId =
    typeof metaTerminal?.terminalSessionId === 'string' &&
    metaTerminal.terminalSessionId.trim().length > 0
      ? metaTerminal.terminalSessionId.trim()
      : typeof metaTerminal?.sessionId === 'string' && metaTerminal.sessionId.trim().length > 0
        ? metaTerminal.sessionId.trim()
        : null;

  const metaTerminalId =
    typeof metaTerminal?.terminalId === 'string' && metaTerminal.terminalId.trim().length > 0
      ? metaTerminal.terminalId.trim()
      : null;

  const fallbackTerminalSessionId =
    metaTerminalId ||
    metaTerminalSessionId ||
    (typeof metadata?.sessionId === 'string' && metadata.sessionId.trim().length > 0
      ? metadata.sessionId.trim()
      : null) ||
    (typeof (payload as any)?.sessionId === 'string' && (payload as any).sessionId.trim().length > 0
      ? ((payload as any).sessionId as string).trim()
      : null) ||
    existingTerminalSessionId;

  const resolvedTerminalSessionId =
    terminalSessionIdCandidate && terminalSessionIdCandidate.trim().length > 0
      ? terminalSessionIdCandidate.trim()
      : fallbackTerminalSessionId;

  const terminalStreamIdCandidateRaw =
    (typeof metaTerminal?.streamId === 'string' && metaTerminal.streamId.trim().length > 0
      ? metaTerminal.streamId.trim()
      : null) ||
    metaTerminalId ||
    metaTerminalSessionId ||
    (typeof metadata?.terminalStreamId === 'string' && metadata.terminalStreamId.trim().length > 0
      ? (metadata.terminalStreamId as string).trim()
      : null) ||
    (existingTerminalStreamId && existingTerminalStreamId.trim().length > 0
      ? existingTerminalStreamId
      : null) ||
    (terminalIdFromPayload && terminalIdFromPayload.startsWith('terminal-')
      ? terminalIdFromPayload
      : null);

  const terminalStreamIdCandidate =
    typeof terminalStreamIdCandidateRaw === 'string' &&
    terminalStreamIdCandidateRaw.trim().length > 0
      ? terminalStreamIdCandidateRaw.trim()
      : null;

  const resolvedTerminalStreamId = terminalStreamIdCandidate || null;

  const hasInteractiveTerminalSession = canStream && !!resolvedTerminalSessionId;
  const placeholderStreamId = streamId;

  if (hasInteractiveTerminalSession && allowTerminalStreaming === false) {
    terminalControllerLog('Terminal stream suppressed by preferences', {
      sessionId,
      resolvedTerminalSessionId,
      terminalStreamIdCandidate,
    });
  }

  const streamTitle = (() => {
    const terminalLabel =
      (resolvedTerminalSessionId && resolvedTerminalSessionId.trim()) ||
      (resolvedTerminalStreamId && resolvedTerminalStreamId.trim()) ||
      null;
    if (terminalLabel) {
      return terminalLabel;
    }
    const liveTitleCandidate = existing?.title;
    const toolDerived =
      typeof toolName === 'string' && toolName.trim().length > 0 ? toolName.trim() : null;
    if (hasInteractiveTerminalSession) {
      return liveTitleCandidate || toolDerived || TERMINAL_STREAM_DEFAULT_LABEL;
    }
    return toolDerived || liveTitleCandidate || 'Live Stream';
  })();

  if (hasInteractiveTerminalSession && allowTerminalStreaming !== false) {
    const interactiveStreamId =
      (resolvedTerminalSessionId && resolvedTerminalSessionId.trim()) ||
      (resolvedTerminalStreamId && resolvedTerminalStreamId.trim()) ||
      streamId;
    if (!interactiveStreamId) {
      terminalControllerLog('Unable to resolve terminal stream id', {
        sessionId,
        resolvedTerminalSessionId,
        terminalStreamIdCandidate,
        fallbackTerminalSessionId,
      });
      return null;
    }
    streamId = interactiveStreamId;
    const sessionStreams = storeState.liveStreams[sessionId] ?? {};
    existing = sessionStreams[interactiveStreamId];

    const sessionStreamKeys = Object.keys(sessionStreams);
    if (!existing) {
      const metadataMatchedStream = Object.values(sessionStreams).find(entry => {
        if (!entry) {
          return false;
        }
        const mediaMetadata =
          entry.media?.kind === 'text' && entry.media.metadata
            ? (entry.media.metadata as Record<string, unknown>)
            : null;
        if (!mediaMetadata) {
          return false;
        }
        const entryTerminalSessionId =
          typeof mediaMetadata.terminalSessionId === 'string'
            ? (mediaMetadata.terminalSessionId as string).trim()
            : null;
        const entryTerminalStreamId =
          typeof mediaMetadata.terminalStreamId === 'string'
            ? (mediaMetadata.terminalStreamId as string).trim()
            : null;
        return (
          (resolvedTerminalStreamId && entryTerminalStreamId === resolvedTerminalStreamId) ||
          (resolvedTerminalSessionId && entryTerminalSessionId === resolvedTerminalSessionId)
        );
      });

      if (metadataMatchedStream) {
        streamId = metadataMatchedStream.streamId;
        existing = metadataMatchedStream;
        terminalControllerLog('Mapped terminal stream via metadata lookup', {
          sessionId,
          resolvedTerminalSessionId,
          resolvedTerminalStreamId,
          streamId,
          sessionStreamKeys,
        });
      } else {
        const firstTerminalStream = Object.values(sessionStreams).find(
          entry => entry?.streamType === 'terminal'
        );
        if (firstTerminalStream) {
          streamId = firstTerminalStream.streamId;
          existing = firstTerminalStream;
          terminalControllerLog('Adopted terminal stream from store snapshot', {
            sessionId,
            resolvedTerminalSessionId,
            resolvedTerminalStreamId,
            streamId,
            sessionStreamKeys,
          });
        } else {
          terminalControllerLog('Terminal stream not yet hydrated in store', {
            sessionId,
            streamId,
            resolvedTerminalSessionId,
            resolvedTerminalStreamId,
            sessionStreamKeys,
          });
        }
      }
    } else if (existing.media?.kind !== 'text' || !existing.media.text) {
      terminalControllerLog('Terminal stream lacks text media, waiting for SSE', {
        sessionId,
        streamId,
        mediaKind: existing.media?.kind,
        hasText: Boolean(existing.media?.kind === 'text' && existing.media.text?.length),
      });
    } else {
      terminalControllerLog('Terminal stream entry ready with text', {
        sessionId,
        streamId,
        textLength: existing.media?.kind === 'text' ? (existing.media.text?.length ?? 0) : 0,
      });
    }

    if (placeholderStreamId !== streamId && placeholderStreamId) {
      setTimeout(() => {
        const { clearLiveStream } = useSessionStreamingStore.getState();
        try {
          clearLiveStream(sessionId, placeholderStreamId);
          terminalControllerLog('Removed placeholder terminal stream', {
            sessionId,
            placeholderStreamId,
            resolvedTerminalSessionId,
            resolvedTerminalStreamId,
          });
        } catch (error) {
          console.warn('[ChatDialogController] Failed to clear placeholder stream', {
            sessionId,
            placeholderStreamId,
            error,
          });
        }
      }, 0);
    }

    const interactiveMetadata: Record<string, unknown> = {
      ...(existingMetadataEntry ?? {}),
      ...(metadata ?? {}),
    };

    interactiveMetadata.terminalSessionId = resolvedTerminalSessionId;
    if (
      typeof interactiveMetadata.terminalStreamId !== 'string' ||
      !(interactiveMetadata.terminalStreamId as string).trim()
    ) {
      interactiveMetadata.terminalStreamId =
        existingTerminalStreamId && typeof existingTerminalStreamId === 'string'
          ? existingTerminalStreamId
          : interactiveStreamId;
    }
    interactiveMetadata.isTerminalStream = true;
    interactiveMetadata.streamSubtype =
      typeof interactiveMetadata.streamSubtype === 'string'
        ? interactiveMetadata.streamSubtype
        : 'terminal_log';
    interactiveMetadata.source =
      typeof interactiveMetadata.source === 'string' ? interactiveMetadata.source : 'terminal';
    interactiveMetadata.provider =
      typeof interactiveMetadata.provider === 'string' ? interactiveMetadata.provider : 'terminal';

    metadata.terminalSessionId = resolvedTerminalSessionId;
    metadata.terminalStreamId = interactiveMetadata.terminalStreamId;
    metadata.isTerminalStream = true;
    metadata.streamSubtype =
      typeof metadata.streamSubtype === 'string' ? metadata.streamSubtype : 'terminal_log';

    payload.metadata = metadata as Record<string, unknown>;

    if (!existing || existing.media?.kind !== 'text' || !existing.media.text) {
      terminalControllerLog('Skipping terminal entry render due to missing media', {
        sessionId,
        streamId,
        hasExisting: Boolean(existing),
        mediaKind: existing?.media?.kind,
      });
      return null;
    }

    const toolEventTimestamp = Date.now();
    const entry: LiveStreamEntry = {
      streamId,
      title: existing.title ?? streamTitle,
      media: existing.media,
      streamType: 'terminal',
      createdAt: existing.createdAt,
      updatedAt: toolEventTimestamp,
      // activityUpdatedAt determines stream ordering - update on tool events so stream moves to front
      activityUpdatedAt: toolEventTimestamp,
      status: existing.status ?? 'running',
      interaction: existing.interaction ?? {
        actions: ['type'],
        target: 'terminal',
        requiresFocus: true,
      },
    };

    terminalControllerLog('Returning interactive terminal entry', {
      sessionId,
      streamId,
      textLength: existing.media?.kind === 'text' ? (existing.media.text?.length ?? 0) : 0,
    });

    return { streamId, entry };
  }

  if (phase === 'start') {
    // Skip any output for open_terminal - let the terminal appear empty and ready
    if (canStream && isOpenTerminal) {
      return null;
    }

    const summary = summarizeArguments(payload.arguments, toolName);
    if (!hasInteractiveTerminalSession) {
      if (summary) {
        const normalized = sanitizeOutputText(summary).trimEnd();
        segments.push(`▶ ${streamTitle}`);
        segments.push(`\`\`\`\n${normalized}\n\`\`\``);
      } else {
        segments.push(`▶ ${streamTitle} started`);
      }
    }
  } else if (phase === 'complete') {
    // Skip any output for open_terminal completion - keep terminal clean
    if (canStream && isOpenTerminal) {
      return null;
    }

    const outputText = result ? extractToolOutputText(result) : null;
    if (canStream && hasInteractiveTerminalSession) {
      // Live PTY stream will surface command output; no additional text needed here
    } else if (canStream) {
      if (outputText && outputText.trim()) {
        const argumentRecord =
          (payload.arguments as Record<string, unknown> | undefined) ?? undefined;
        const commandText =
          argumentRecord && typeof argumentRecord['command'] === 'string'
            ? (argumentRecord['command'] as string)
            : '';
        const normalized = stylizeFilesystemOutput(
          commandText,
          sanitizeOutputText(outputText).trimEnd()
        );
        segments.push(normalized);
      }
      // Don't show "(no output)" for commands that legitimately have no output
    } else if (outputText && outputText.trim()) {
      const normalized = sanitizeOutputText(outputText).trimEnd();
      segments.push(`⏹ ${streamTitle} output\n`);
      segments.push(`\`\`\`\n${normalized}\n\`\`\``);
    } else {
      segments.push(`⏹ ${streamTitle} completed`);
    }
  } else {
    const message = sanitizeOutputText(errorText || 'Tool execution failed.').trim();
    if (canStream) {
      segments.push(
        message
          ? `${ANSI_ERROR}✖ ${message}${ANSI_RESET}`
          : `${ANSI_ERROR}✖ ${streamTitle}${ANSI_RESET}`
      );
    } else {
      segments.push(`⛔ ${streamTitle} failed`);
      if (message) {
        segments.push(message);
      }
    }
  }

  const existingText = existing && existing.media?.kind === 'text' ? existing.media.text : '';
  const newSegmentText = segments.join('\n');
  const normalizedExisting = existingText.replace(/\r/g, '');
  const normalizedNewSegment = newSegmentText.replace(/\r/g, '');
  const isDuplicateSegment =
    canStream &&
    normalizedExisting.length > 0 &&
    normalizedNewSegment.trim().length > 0 &&
    normalizedExisting.endsWith(normalizedNewSegment.trimEnd());

  const mergedText = isDuplicateSegment
    ? existingText
    : limitTextLength(
        [existingText, newSegmentText].filter(Boolean).join(existingText ? '\n' : ''),
        6000
      );

  const mediaMetadata: Record<string, unknown> =
    existing?.media?.kind === 'text' && existing.media.metadata
      ? { ...(existing.media.metadata as Record<string, unknown>) }
      : {};

  if (resolvedTerminalSessionId) {
    mediaMetadata.terminalSessionId = resolvedTerminalSessionId;
    if (
      typeof mediaMetadata.terminalStreamId !== 'string' ||
      !(mediaMetadata.terminalStreamId as string).trim()
    ) {
      mediaMetadata.terminalStreamId = resolvedTerminalSessionId;
    }
    mediaMetadata.isTerminalStream = true;
  }

  if (metadata) {
    const metadataKeys = [
      'terminalSessionId',
      'streamSubtype',
      'source',
      'provider',
      'desktopAppleBundleId',
      'latestScreenshot',
      'sessionAssetUri',
      'screenshotPath',
      'outputPath',
    ];
    metadataKeys.forEach(key => {
      const value = (metadata as Record<string, unknown>)[key];
      if (value !== undefined && mediaMetadata[key] === undefined) {
        mediaMetadata[key] = value;
      }
    });
  }

  if (
    resolvedImageMedia &&
    (resolvedImageMedia.media.kind === 'image' || resolvedImageMedia.media.kind === 'video')
  ) {
    const candidateMeta =
      (resolvedImageMedia.media.metadata as Record<string, unknown> | undefined) ?? undefined;
    if (candidateMeta) {
      Object.entries(candidateMeta).forEach(([key, value]) => {
        if (mediaMetadata[key] === undefined) {
          mediaMetadata[key] = value as unknown;
        }
      });
    }
  }

  const metadataScreenshotCandidate =
    typeof (metadata as Record<string, unknown> | undefined)?.latestScreenshot === 'string'
      ? ((metadata as Record<string, unknown>).latestScreenshot as string)
      : undefined;
  if (metadataScreenshotCandidate && mediaMetadata['latestScreenshot'] === undefined) {
    mediaMetadata['latestScreenshot'] = metadataScreenshotCandidate;
  }
  if (derivedScreenshotPath) {
    if (mediaMetadata['screenshotPath'] === undefined) {
      mediaMetadata['screenshotPath'] = derivedScreenshotPath;
    }
    if (mediaMetadata['latestScreenshot'] === undefined) {
      mediaMetadata['latestScreenshot'] = derivedScreenshotPath;
    }
    if (mediaMetadata['sessionAssetUri'] === undefined) {
      mediaMetadata['sessionAssetUri'] = derivedScreenshotPath;
    }
  }

  const hasMediaMetadata = Object.keys(mediaMetadata).length > 0;

  // Only create live stream entries when terminal streaming is enabled
  // This prevents terminal snapshot cards from appearing for non-streaming sessions
  if (!canStream) {
    return null;
  }

  const toolEventTimestampNonInteractive = Date.now();
  const entry: LiveStreamEntry = {
    streamId,
    title: streamTitle,
    media: {
      kind: 'text',
      text: hasInteractiveTerminalSession ? mergedText : mergedText || `${streamTitle} activity`,
      label: streamTitle,
      format: 'ansi',
      metadata: hasMediaMetadata ? mediaMetadata : null,
    },
    streamType: 'terminal',
    createdAt: existing?.createdAt ?? toolEventTimestampNonInteractive,
    updatedAt: toolEventTimestampNonInteractive,
    // activityUpdatedAt determines stream ordering - update on tool events so stream moves to front
    activityUpdatedAt: toolEventTimestampNonInteractive,
    status: phase === 'start' ? 'running' : phase === 'complete' ? 'ended' : 'error',
    interaction: {
      actions: ['type'],
      target: 'terminal',
      requiresFocus: true,
    },
  };

  updateLiveStream(sessionId, entry);

  return { streamId, entry };
};

const extractStreamSessionId = (payload: unknown, fallback?: string | null): string | null => {
  const seen = new Set<unknown>();

  const normalize = (value: unknown): string | null => {
    if (typeof value === 'string') {
      const trimmed = value.trim();
      if (trimmed.length > 0) {
        return trimmed;
      }
    }
    return null;
  };

  const collectFromRecord = (record: Record<string, unknown> | null | undefined): string | null => {
    if (!record || seen.has(record)) {
      return null;
    }
    seen.add(record);

    const candidateKeys = [
      'terminalSessionId',
      'terminalId',
      'terminal_id',
      'sessionId',
      'session_id',
    ];

    for (const key of candidateKeys) {
      const match = normalize(record[key]);
      if (match) {
        return match;
      }
    }

    const nestedCandidates: Array<Record<string, unknown> | null | undefined> = [
      typeof record.terminal === 'object' ? (record.terminal as Record<string, unknown>) : null,
      typeof record.metadata === 'object' ? (record.metadata as Record<string, unknown>) : null,
      typeof record._meta === 'object' ? (record._meta as Record<string, unknown>) : null,
      typeof record.result === 'object' ? (record.result as Record<string, unknown>) : null,
      Array.isArray(record.outputs) && record.outputs.length > 0
        ? (record.outputs[0] as Record<string, unknown>)
        : null,
    ];

    for (const nested of nestedCandidates) {
      const candidate = collectFromRecord(nested ?? null);
      if (candidate) {
        return candidate;
      }
    }

    return null;
  };

  if (payload && typeof payload === 'object') {
    const source = payload as Record<string, unknown>;
    const direct = collectFromRecord(source);
    if (direct) {
      return direct;
    }

    const dataRecord =
      typeof source.data === 'object' ? (source.data as Record<string, unknown>) : null;
    const metadataRecord =
      typeof source.metadata === 'object' ? (source.metadata as Record<string, unknown>) : null;

    const dataMatch = collectFromRecord(dataRecord);
    if (dataMatch) {
      return dataMatch;
    }
    const metadataMatch = collectFromRecord(metadataRecord);
    if (metadataMatch) {
      return metadataMatch;
    }
  }

  if (fallback && fallback.trim()) {
    return fallback.trim();
  }
  return null;
};

type ControllerConfig = Omit<ChatDialogProps, 'messagePlaceholder' | 'allowSessionActions'>;

export type AttachmentPayload = SessionMessageAttachment & {
  mimeType: string;
  size: number;
  base64: string;
  localUri?: string | null;
};

type ChatDialogController = {
  message: string;
  setMessage: Dispatch<SetStateAction<string>>;
  loading: boolean;
  sessionId: string | null;
  currentSession: SessionConversation | null;
  agent: ChatAgentSummary | null;
  examplePhrases: string[];
  streamingOutput: string;
  errorBanner: string | null;
  pendingToolApproval: SessionPausedAction | null;
  approvingToolId: string | null;
  liveStreams: LiveStreamEntry[];
  hasMessages: boolean;
  canSend: boolean;
  sessionMessages: SessionConversation['messages'];
  approvalToolName: string;
  handleApproveTool: (toolExecutionId: string) => Promise<void>;
  handleRejectTool: (toolExecutionId: string) => Promise<void>;
  handleSendMessage: (options?: { attachment?: AttachmentPayload | null }) => Promise<void>;
  handleExamplePhraseClick: (phrase: string) => void;
  resetAndClose: () => void;
  clearErrorBanner: () => void;
  abortStreaming: () => Promise<void>;
  isStreamActive: boolean;
  isBackendSessionActive: boolean;
  streamPreferences: StreamPreferences;
  reconnectSession: () => Promise<void>;
  handleQueueMessage: () => Promise<void>;
  queuedMessages: SessionQueuedMessage[];
  queuedPendingCount: number;
  queueing: boolean;
};

export function useChatDialogController({
  isOpen,
  onClose,
  agentId,
  provider,
  defaultModel = null,
  initialMessage = '',
  autoLaunch = false,
  onAutoLaunchComplete,
  initialSession = null,
  streamPreferencesOverride,
  agentConfigOverride = null,
  hideToolEvents = false,
  sessionApiConfig,
  forkSessionId = null,
  sessionContext = null,
  examplePhraseTagFilter = null,
}: ControllerConfig): ChatDialogController {
  // For autoLaunch, don't prefill the input (user doesn't need to see it)
  // For manual launches, prefill by default
  const [message, setMessage] = useState(() => (autoLaunch ? '' : (initialMessage ?? '')));
  const [loading, setLoading] = useState(false);
  const [sessionId, setSessionId] = useState<string | null>(
    initialSession?.id ?? forkSessionId ?? null
  );
  const sessionIdRef = useRef<string | null>(sessionId);
  const [recordingPollActive, setRecordingPollActive] = useState(false);
  const recordingPollRef = useRef<NodeJS.Timeout | null>(null);
  const [currentSession, setCurrentSession] = useState<SessionConversation | null>(null);

  const normalizedSessionContext = useMemo(() => {
    if (typeof sessionContext !== 'string') {
      return null;
    }
    const trimmed = sessionContext.trim();
    return trimmed.length > 0 ? trimmed : null;
  }, [sessionContext]);

  // When an initialSession arrives after mount (e.g., remote chat), seed session tracking
  // so hydration and rebuilds use the correct ID before any user-initiated streams start.
  useEffect(() => {
    const targetInitialId = initialSession?.id;
    if (!targetInitialId) {
      return;
    }
    if (!sessionIdRef.current) {
      sessionIdRef.current = targetInitialId;
    }
    if (!sessionId) {
      setSessionId(targetInitialId);
    }
  }, [initialSession?.id, sessionId]);

  // Track locked streams to prevent status regression
  const streamStatusLocksRef = useRef<Set<string>>(new Set());
  const liveStreamHydrationStateRef = useRef<
    Record<string, { inflight: boolean; lastHydratedAt: number; hydratedOnce: boolean }>
  >({});
  const hadLiveStreamsRef = useRef(false);
  const pruneToolStreams = useCallback((targetSessionId: string) => {
    // No-op: All streams should persist after session ends
  }, []);

  const updateToolExecutionRecord = useCallback(
    (
      targetSessionId: string,
      executionId: string,
      updater: (previous?: ToolExecutionRecord) => ToolExecutionRecord | null
    ) => {
      if (!executionId) {
        return;
      }

      setCurrentSession(prev => {
        if (!prev || prev.id !== targetSessionId) {
          return prev;
        }

        const existingExecutions = prev.toolExecutions ?? [];
        const index = existingExecutions.findIndex(exec => exec.id === executionId);
        const previousRecord = index >= 0 ? existingExecutions[index] : undefined;
        const nextRecord = updater(previousRecord);

        if (!nextRecord) {
          if (index === -1) {
            return prev;
          }
          const reducedExecutions = [...existingExecutions];
          reducedExecutions.splice(index, 1);
          return {
            ...prev,
            toolExecutions: reducedExecutions,
          };
        }

        const nextExecutions = [...existingExecutions];
        if (index >= 0) {
          nextExecutions[index] = nextRecord;
        } else {
          nextExecutions.push(nextRecord);
        }

        return {
          ...prev,
          toolExecutions: nextExecutions,
        };
      });
    },
    []
  );
  const [forkedFromSessionId, setForkedFromSessionId] = useState<string | null>(forkSessionId);
  const [streamingOutput, setStreamingOutput] = useState('');
  const [pendingToolApproval, setPendingToolApproval] = useState<SessionPausedAction | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [approvingToolId, setApprovingToolId] = useState<string | null>(null);
  const [queuedMessages, setQueuedMessages] = useState<SessionQueuedMessage[]>([]);
  const [queuedPendingCount, setQueuedPendingCount] = useState<number>(0);
  const [queueSubmitting, setQueueSubmitting] = useState(false);
  const [isStreamActive, setIsStreamActive] = useState(false);

  const initialMessageRef = useRef(initialMessage || '');
  const autoLaunchTriggeredRef = useRef(false);
  const previousIsOpenRef = useRef(false);
  const hydratedSessionsRef = useRef<Set<string>>(new Set());
  const activeStreamIdRef = useRef<string | null>(null);
  const activeStreamControllerRef = useRef<AbortController | null>(null);
  const approvalTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  const forkHydratedRef = useRef(false);
  const sessionEventsRef = useRef<Record<string, SessionEvent[]>>({});
  const processedEventCountsRef = useRef<Record<string, number>>({});
  const liveProcessedEventBufferRef = useRef<Record<string, Set<string>>>({});
  const pendingRebuildSessionsRef = useRef<Set<string>>(new Set());
  const sessionLatencyStatsRef = useRef<
    Record<
      string,
      {
        maxServerToClient: number;
        maxSourceToClient: number;
        lastWarningAt: number;
      }
    >
  >({});
  const sessionContextRef = useRef<Record<string, SessionContextSnapshot>>({});
  const appliedSnapshotVersionRef = useRef<number | null>(null);
  const pendingClientMessagesRef = useRef<Record<string, SessionMessage[]>>({});

  const { info, error: showError } = useToast();
  const updateLiveStream = useSessionStreamingStore(state => state.updateLiveStream);
  const clearLiveStream = useSessionStreamingStore(state => state.clearLiveStream);
  const activeSessionsMap = useSessionStreamingStore(state => state.activeSessions);
  const endedSessionsMap = useSessionStreamingStore(state => state.endedSessions);
  const markActive = useSessionStreamingStore(state => state.markActive);
  const markComplete = useSessionStreamingStore(state => state.markComplete);
  const markSessionEnded = useSessionStreamingStore(state => state.markSessionEnded);
  // Use same derivation as targetSessionId in SSE subscription to avoid race condition
  // where events are stored under one key but read under another
  const effectiveSessionId =
    sessionIdRef.current ??
    sessionId ??
    initialSession?.id ??
    forkSessionId ??
    currentSession?.id ??
    null;
  const liveStreamMapRaw = useSessionLiveStreams(effectiveSessionId);
  const deferredLiveStreamMap = useDeferredValue(liveStreamMapRaw);
  const loadRecentConversations = useSessionHistoryStore(state => state.loadRecentConversations);

  const refreshQueuedMessages = useCallback(
    async (targetSessionId?: string) => {
      const activeSessionId =
        targetSessionId ?? sessionIdRef.current ?? sessionId ?? currentSession?.id ?? null;
      if (!activeSessionId) {
        setQueuedMessages([]);
        setQueuedPendingCount(0);
        return;
      }

      try {
        // Use context-aware path: IPC routes don't have remote-access prefix
        const isElectron = typeof window !== 'undefined' && !!(window as any).electronAPI;
        const basePath = `/provider-invocations/sessions/${encodeURIComponent(activeSessionId)}/queue`;
        const path = isElectron
          ? `${basePath}?agentId=${encodeURIComponent(agentId)}`
          : `${REMOTE_ACCESS_ROUTES.user.sessionQueue.replace(
              ':sessionId',
              encodeURIComponent(activeSessionId)
            )}?agentId=${encodeURIComponent(agentId)}`;
        const response = await api.call<{
          queued?: SessionQueuedMessage[];
          pendingCount?: number;
        } | null>({
          method: 'GET',
          path,
        });

        const items =
          response && Array.isArray((response as any).queued)
            ? ((response as any).queued as SessionQueuedMessage[])
            : [];
        const pendingCount =
          response && typeof (response as any).pendingCount === 'number'
            ? (response as any).pendingCount
            : items.filter(item => item.status === 'pending').length;

        setQueuedMessages(items);
        setQueuedPendingCount(pendingCount);
      } catch (error) {
        console.warn('⚠️ [ChatDialog] Failed to refresh queued messages:', error);
      }
    },
    [agentId, api]
  );

  const initialSessionId = initialSession?.id ?? null;
  const storeSessionKey = sessionId ?? initialSessionId ?? forkSessionId ?? null;
  const storeActiveSession = storeSessionKey ? activeSessionsMap[storeSessionKey] : undefined;
  const storeSessionEnded = storeSessionKey ? Boolean(endedSessionsMap[storeSessionKey]) : false;
  const storeSessionStopped =
    Boolean(storeActiveSession && storeActiveSession.status === 'stopped') && !storeSessionEnded;
  const isStoppedSession = storeSessionEnded || storeSessionStopped;
  const storeSessionActiveStatus =
    Boolean(storeActiveSession && (storeActiveSession.status ?? 'active') === 'active') &&
    !storeSessionEnded;

  const lastLiveStreamMapRef = useRef<SessionLiveStreamMap | null>(null);
  const liveStreamMap = useMemo(() => {
    const candidate = deferredLiveStreamMap;
    if (candidate && Object.keys(candidate).length > 0) {
      lastLiveStreamMapRef.current = candidate;
      return candidate;
    }

    if (storeSessionEnded || storeSessionStopped) {
      // When session ends/stops, preserve the cached streams instead of clearing them
      // This prevents the terminal stream from disappearing before the session data is fully loaded
      return lastLiveStreamMapRef.current ?? candidate ?? null;
    }

    return lastLiveStreamMapRef.current ?? candidate ?? null;
  }, [deferredLiveStreamMap, storeSessionEnded, storeSessionStopped]);

  const updateStreamingOutput = useCallback((updater: (prev: string) => string) => {
    setStreamingOutput(prev => updater(prev));
  }, []);

  const liveStreamsRunning = useMemo(() => {
    if (!liveStreamMap) {
      return false;
    }
    return Object.values(liveStreamMap).some(entry => entry.status === 'running');
  }, [liveStreamMap]);

  const isStoreStreaming = useMemo(() => {
    if (isStoppedSession) {
      return false;
    }
    if (!storeActiveSession) {
      return liveStreamsRunning;
    }

    const status = storeActiveSession.status;
    if (status === 'stopped' || status === 'ended') {
      return liveStreamsRunning;
    }

    if (storeActiveSession.hasPendingApproval) {
      return false;
    }

    if (storeActiveSession.isStreaming) {
      return true;
    }

    const hasStreamingOutput =
      typeof storeActiveSession.streamingOutput === 'string' &&
      storeActiveSession.streamingOutput.length > 0;

    return hasStreamingOutput || liveStreamsRunning;
  }, [
    isStoppedSession,
    storeSessionEnded,
    storeSessionStopped,
    storeActiveSession?.status,
    storeActiveSession?.hasPendingApproval,
    storeActiveSession?.isStreaming,
    storeActiveSession?.streamingOutput,
    liveStreamsRunning,
  ]);

  const effectiveLoading = loading || isStoreStreaming;
  // Note: Session snapshots removed - all data now fetched from backend on session open

  useEffect(() => {
    if (isStoreStreaming) {
      setIsStreamActive(true);
    } else if (!loading) {
      setIsStreamActive(false);
    }
  }, [isStoreStreaming, loading]);

  const streamPreferences = useMemo<StreamPreferences>(() => {
    const defaults: StreamPreferences = {
      browser: true,
      app: false,
      desktop: false,
      terminal: true,
    };
    if (!streamPreferencesOverride) {
      return defaults;
    }
    return {
      browser:
        typeof streamPreferencesOverride.browser === 'boolean'
          ? streamPreferencesOverride.browser
          : defaults.browser,
      app:
        typeof streamPreferencesOverride.app === 'boolean'
          ? streamPreferencesOverride.app
          : typeof streamPreferencesOverride.desktop === 'boolean'
            ? streamPreferencesOverride.desktop
            : defaults.app,
      desktop:
        typeof streamPreferencesOverride.desktop === 'boolean'
          ? streamPreferencesOverride.desktop
          : defaults.desktop,
      terminal:
        typeof streamPreferencesOverride.terminal === 'boolean'
          ? streamPreferencesOverride.terminal
          : defaults.terminal,
    };
  }, [streamPreferencesOverride]);

  // Use a targeted selector to only re-render when the specific agent changes
  // Subscribing to the entire agents array caused unnecessary re-renders on any agent update
  const agentFromStore = useAgentStore(
    useCallback(
      state => {
        if (!agentId) return null;
        return (
          state.agents.find(entry => entry.id === agentId) ??
          state.agents.find(entry => {
            const candidateSlug = (entry as { slug?: string }).slug;
            return typeof candidateSlug === 'string' && candidateSlug === agentId;
          }) ??
          null
        );
      },
      [agentId]
    )
  );
  const hydrationRetryAttemptsRef = useRef<Record<string, number>>({});
  const hydrationInflightRef = useRef<Record<string, boolean>>({});
  const streamHydrationOpenRef = useRef(false);

  const applySnapshotsToLiveStreamStore = useCallback(
    (
      targetSessionId: string | null | undefined,
      snapshots?: Record<string, SessionLiveStreamSnapshot> | null,
      options: { force?: boolean; assumeFinalized?: boolean } = {}
    ) => {
      if (!targetSessionId || !snapshots || Object.keys(snapshots).length === 0) {
        return;
      }

      const snapshotEntries = Object.values(snapshots)
        .map(snapshot =>
          snapshotToLiveStreamEntry(snapshot, targetSessionId, {
            assumeFinalized: options.assumeFinalized,
          })
        )
        .filter((entry): entry is LiveStreamEntry => Boolean(entry));

      if (snapshotEntries.length === 0) {
        if (!options.force) {
          return;
        }
        return;
      }

      const streamingStore = useSessionStreamingStore.getState();
      const sessionStreams = streamingStore.liveStreams[targetSessionId] ?? {};
      const entriesToHydrate: LiveStreamEntry[] = [];

      snapshotEntries.forEach(entry => {
        let mergedEntry = entry;
        const storeEntry = sessionStreams[entry.streamId];
        if (entry.streamType === 'terminal' && entry.streamId) {
          const existing = sessionStreams[entry.streamId];

          if (existing) {
            const existingText =
              existing.media?.kind === 'text' && typeof existing.media.text === 'string'
                ? existing.media.text
                : '';
            const incomingText =
              entry.media?.kind === 'text' && typeof entry.media.text === 'string'
                ? entry.media.text
                : '';
            const existingLength = existingText.length;
            const incomingLength = incomingText.length;
            const shouldPreserveExisting =
              existingLength > 0 && (incomingLength === 0 || incomingLength < existingLength);

            if (shouldPreserveExisting && existing.media?.kind === 'text') {
              mergedEntry = {
                ...entry,
                media: {
                  ...(existing.media as any),
                  metadata: {
                    ...(existing.media.metadata ?? null),
                    ...(entry.media?.metadata ?? null),
                  },
                },
              };
            }
          }
        }

        // If incoming snapshot has no media/path and store has media, preserve last good media
        if (
          (!mergedEntry.media ||
            (mergedEntry.media.kind !== 'text' &&
              typeof (mergedEntry.media as any).path !== 'string')) &&
          storeEntry?.media
        ) {
          mergedEntry = {
            ...mergedEntry,
            media: storeEntry.media,
            updatedAt: storeEntry.updatedAt ?? mergedEntry.updatedAt,
          };
        }

        entriesToHydrate.push(mergedEntry);
      });

      if (entriesToHydrate.length > 0) {
        streamingStore.hydrateLiveStreams(targetSessionId, entriesToHydrate);
      }
    },
    []
  );

  useEffect(() => {
    sessionIdRef.current = sessionId;
    appliedSnapshotVersionRef.current = null;
  }, [sessionId]);

  useEffect(() => {
    const activeSessionId = sessionIdRef.current ?? sessionId ?? currentSession?.id ?? null;
    if (!activeSessionId) {
      setQueuedMessages([]);
      setQueuedPendingCount(0);
      return;
    }
    void refreshQueuedMessages(activeSessionId);
  }, [sessionId, currentSession?.id, refreshQueuedMessages]);

  const rebuildConversationFromEvents = useCallback(
    (targetSessionId: string) => {
      const context = sessionContextRef.current[targetSessionId];
      if (!context) {
        return;
      }
      const start =
        typeof performance !== 'undefined' && typeof performance.now === 'function'
          ? performance.now()
          : Date.now();
      const events = sessionEventsRef.current[targetSessionId] ?? [];
      const conversation = buildConversationFromEvents(context, events);
      sessionContextRef.current[targetSessionId] = {
        ...context,
        metadata: conversation.metadata,
        title: conversation.title,
        liveStreamSnapshots: conversation.liveStreamSnapshots,
      };
      // Backend manages session state via SSE
      if (sessionIdRef.current === targetSessionId) {
        setCurrentSession(conversation);
      }
      const end =
        typeof performance !== 'undefined' && typeof performance.now === 'function'
          ? performance.now()
          : Date.now();
      const duration = end - start;
      if (duration > 50) {
        console.debug('[ChatDialog] Conversation rebuild duration', {
          sessionId: targetSessionId,
          eventsCount: events.length,
          durationMs: Math.round(duration),
        });
      }
    },
    [setCurrentSession]
  );

  const scheduleConversationRebuild = useCallback(
    (targetSessionId: string) => {
      if (!targetSessionId) {
        return;
      }
      if (pendingRebuildSessionsRef.current.has(targetSessionId)) {
        return;
      }
      pendingRebuildSessionsRef.current.add(targetSessionId);
      const flush = () => {
        pendingRebuildSessionsRef.current.delete(targetSessionId);
        rebuildConversationFromEvents(targetSessionId);
      };
      if (typeof queueMicrotask === 'function') {
        queueMicrotask(flush);
      } else {
        Promise.resolve()
          .then(flush)
          .catch(error => {
            pendingRebuildSessionsRef.current.delete(targetSessionId);
            console.warn('⚠️ [ChatDialog] Failed to queue conversation rebuild', error);
          });
      }
    },
    [rebuildConversationFromEvents]
  );

  const appendSessionEvents = useCallback(
    (targetSessionId: string, events: SessionEvent | SessionEvent[]) => {
      if (!targetSessionId) {
        return;
      }
      const incoming = Array.isArray(events) ? events : [events];
      if (incoming.length === 0) {
        return;
      }
      const existing = sessionEventsRef.current[targetSessionId] ?? [];
      const nextEvents = existing.length > 0 ? [...existing] : [];

      let lastTimestamp =
        existing.length > 0
          ? (existing[existing.length - 1]?.timestamp.getTime() ?? -Infinity)
          : -Infinity;
      let needsSort = false;

      for (let index = 0; index < incoming.length; index += 1) {
        const candidate = incoming[index];
        const candidateTs = candidate.timestamp.getTime();
        if (candidateTs < lastTimestamp) {
          needsSort = true;
        }
        nextEvents.push(candidate);
        lastTimestamp = candidateTs;
      }

      if (needsSort) {
        nextEvents.sort((a, b) => a.timestamp.getTime() - b.timestamp.getTime());
      }

      sessionEventsRef.current[targetSessionId] = nextEvents;
      scheduleConversationRebuild(targetSessionId);
    },
    [scheduleConversationRebuild]
  );

  const recordServerTiming = useCallback((event: StreamEvent, sessionId: string) => {
    if (!sessionId || !event || typeof event !== 'object') {
      return;
    }
    const timing = event.__serverTiming;
    if (!timing || typeof timing !== 'object') {
      return;
    }
    const clientReceivedAt = Date.now();
    const computeLatency = (value: unknown): number | null => {
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        return null;
      }
      return Math.max(0, clientReceivedAt - value);
    };
    const serverLatency = computeLatency(timing.emittedAt);
    const sourceLatency = computeLatency(timing.sourceTimestamp);

    const stats = sessionLatencyStatsRef.current[sessionId] ?? {
      maxServerToClient: 0,
      maxSourceToClient: 0,
      lastWarningAt: 0,
    };

    if (serverLatency !== null) {
      stats.maxServerToClient = Math.max(stats.maxServerToClient, serverLatency);
    }
    if (sourceLatency !== null) {
      stats.maxSourceToClient = Math.max(stats.maxSourceToClient, sourceLatency);
    }

    // Latency warnings disabled to reduce console spam
    // const shouldWarn =
    //   (serverLatency !== null && serverLatency > 600) ||
    //   (sourceLatency !== null && sourceLatency > 1200);

    // if (shouldWarn && clientReceivedAt - stats.lastWarningAt > 5000) {
    //   console.warn('[ChatDialog] High event latency detected', {
    //     sessionId,
    //     eventType: event.type,
    //     serverLatencyMs: serverLatency ?? undefined,
    //     sourceLatencyMs: sourceLatency ?? undefined,
    //     ingestLagMs:
    //       typeof timing.ingestLagMs === 'number' && Number.isFinite(timing.ingestLagMs)
    //         ? timing.ingestLagMs
    //         : undefined,
    //   });
    //   stats.lastWarningAt = clientReceivedAt;
    // }

    sessionLatencyStatsRef.current[sessionId] = stats;
  }, []);

  const appendPendingMessages = useCallback(
    (targetSessionId: string) => {
      if (!targetSessionId) {
        return;
      }
      const pending = pendingClientMessagesRef.current[targetSessionId];
      if (!pending || pending.length === 0) {
        return;
      }

      const existingEvents = sessionEventsRef.current[targetSessionId] ?? [];
      const existingSignatures = new Set<string>();
      const existingClientIds = new Set<string>();
      existingEvents.forEach(event => {
        if (event.kind === 'message') {
          existingSignatures.add(buildMessageSignature(event.message));
          const clientId = (event.message as any)[CLIENT_MESSAGE_ID_KEY];
          if (typeof clientId === 'string' && clientId) {
            existingClientIds.add(clientId);
          }
        }
      });

      const remaining: SessionMessage[] = [];
      pending.forEach(message => {
        const signature = buildMessageSignature(message);
        const clientId = ensureClientMessageId(message);
        if (clientId && existingClientIds.has(clientId)) {
          // Message already exists in events, don't keep in pending
          return;
        }
        if (existingSignatures.has(signature)) {
          // Server conversation already includes an equivalent message
          return;
        }
        existingSignatures.add(signature);
        if (clientId) {
          existingClientIds.add(clientId);
        }
        remaining.push(message);
      });

      if (remaining.length > 0) {
        pendingClientMessagesRef.current[targetSessionId] = remaining;
      } else {
        delete pendingClientMessagesRef.current[targetSessionId];
      }
    },
    [appendSessionEvents]
  );

  const initializeSessionFromConversation = useCallback(
    (conversation: SessionConversation) => {
      const normalized = sanitizeConversationUserMessages(
        dedupeSessionToolExecutions(conversation)
      );
      const toMillis = (value: unknown): number | undefined => {
        if (!value) return undefined;
        if (value instanceof Date) return value.getTime();
        if (typeof value === 'number') return value;
        if (typeof value === 'string') {
          const parsed = new Date(value);
          if (!Number.isNaN(parsed.getTime())) {
            return parsed.getTime();
          }
        }
        return undefined;
      };
      const lastMessage = Array.isArray(normalized.messages)
        ? normalized.messages[normalized.messages.length - 1]
        : undefined;
      const fallbackStart =
        normalized.startTime instanceof Date
          ? normalized.startTime.getTime()
          : toMillis(normalized.startTime);
      const lastActivityMs =
        toMillis(normalized.lastActivity) ??
        toMillis(lastMessage?.timestamp) ??
        fallbackStart ??
        Date.now();
      const metadataAgentName =
        normalized.metadata &&
        typeof (normalized.metadata as Record<string, unknown>).agentName === 'string'
          ? ((normalized.metadata as Record<string, unknown>).agentName as string)
          : undefined;
      sessionContextRef.current[normalized.id] = {
        sessionId: normalized.id,
        agentId: normalized.agentId,
        agentName: normalized.agentName,
        sessionPath: normalized.sessionPath,
        startTime: normalized.startTime,
        metadata: normalized.metadata,
        title: normalized.title,
        liveStreamSnapshots: normalized.liveStreamSnapshots,
      };
      sessionEventsRef.current[normalized.id] = conversationToEvents(normalized);
      appendPendingMessages(normalized.id);
      rebuildConversationFromEvents(normalized.id);
      const existingEvents = sessionEventsManager.getSessionEvents(normalized.id);
      processedEventCountsRef.current[normalized.id] = 0;
      delete liveProcessedEventBufferRef.current[normalized.id];
      applySnapshotsToLiveStreamStore(normalized.id, normalized.liveStreamSnapshots ?? undefined, {
        assumeFinalized: true,
      });
    },
    [appendPendingMessages, rebuildConversationFromEvents, applySnapshotsToLiveStreamStore]
    // markActive is a Zustand store method and is stable, no need to include in deps
  );

  const resolveInitSessionPath = useCallback(
    (targetAgentId: string | null | undefined, providerParam: Provider) => {
      const buildOverride = sessionApiConfig?.buildInitSessionPath;
      if (buildOverride) {
        try {
          const overridePath = buildOverride(targetAgentId ?? null, providerParam);
          if (typeof overridePath === 'string' && overridePath.trim().length > 0) {
            return overridePath.trim();
          }
        } catch (error) {
          console.warn('⚠️ Failed to resolve custom init session path:', error);
        }
      }
      if (!targetAgentId) {
        return null;
      }
      return `/agents/${encodeURIComponent(targetAgentId)}/sessions/init`;
    },
    [sessionApiConfig]
  );

  const resolveGetSessionPath = useCallback(
    (targetSessionId: string, targetAgentId: string | null | undefined) => {
      if (!targetSessionId) {
        return null;
      }
      const builder = sessionApiConfig?.buildGetSessionPath;
      if (builder) {
        try {
          const overridePath = builder(targetSessionId, targetAgentId ?? null);
          if (overridePath === null) {
            return null;
          }
          if (typeof overridePath === 'string' && overridePath.trim().length > 0) {
            return overridePath.trim();
          }
        } catch (error) {
          console.warn('⚠️ Failed to resolve custom get session path:', error);
        }
      }
      const encodedSessionId = encodeURIComponent(targetSessionId);
      const basePath = `/sessions/${encodedSessionId}`;
      if (!targetAgentId) {
        return basePath;
      }
      const separator = basePath.includes('?') ? '&' : '?';
      return `${basePath}${separator}agentId=${encodeURIComponent(targetAgentId)}`;
    },
    [sessionApiConfig]
  );

  const hydrateSessionLiveStreams = useCallback(
    async (
      targetAgentId: string | null,
      targetSessionId: string | null,
      options: { force?: boolean } = {}
    ) => {
      if (!targetAgentId || !targetSessionId) {
        console.warn(`⚠️ [ChatDialog] Missing agentId or sessionId for hydration`);
        return;
      }

      const forceRefresh = options.force === true;
      const now = Date.now();
      const hydrationState = liveStreamHydrationStateRef.current[targetSessionId];

      if (!forceRefresh && hydrationState?.inflight) {
        if (ENABLE_SESSION_DEBUG_LOGS) {
          console.log(
            `⏳ [ChatDialog] hydrateSessionLiveStreams skipped (in-flight) for ${targetSessionId}`
          );
        }
        return;
      }

      if (
        !forceRefresh &&
        hydrationState?.lastHydratedAt &&
        now - hydrationState.lastHydratedAt < 1500
      ) {
        if (ENABLE_SESSION_DEBUG_LOGS) {
          console.log(`⏳ [ChatDialog] hydrateSessionLiveStreams throttled for ${targetSessionId}`);
        }
        return;
      }

      const hasHydratedOnce = hydrationState?.hydratedOnce === true;

      if (!forceRefresh && hasHydratedOnce) {
        const storeStreams = useSessionStreamingStore.getState().liveStreams[targetSessionId];
        if (
          storeStreams &&
          Object.keys(storeStreams).length > 0 &&
          !sessionHasPendingRecordings(storeStreams)
        ) {
          if (ENABLE_SESSION_DEBUG_LOGS) {
            console.log(
              `⏭️ [ChatDialog] Skipping stream hydration for ${targetSessionId} (no pending recordings)`
            );
          }
          return;
        }
      }

      liveStreamHydrationStateRef.current[targetSessionId] = {
        inflight: true,
        lastHydratedAt: hydrationState?.lastHydratedAt ?? 0,
        hydratedOnce: hydrationState?.hydratedOnce ?? false,
      };

      if (ENABLE_SESSION_DEBUG_LOGS) {
        console.log(
          `🔄 [ChatDialog] hydrateSessionLiveStreams called for session ${targetSessionId}, force=${options.force}`
        );
        console.log(
          `🔄 [ChatDialog] Fetching live streams for session ${targetSessionId} from backend`
        );
      }

      try {
        const encodedAgent = encodeURIComponent(targetAgentId);
        const encodedSession = encodeURIComponent(targetSessionId);
        const response = await api.call<{
          success: boolean;
          events?: LiveStreamEvent[];
          snapshots?: Record<string, SessionLiveStreamSnapshot>;
        }>({
          method: 'GET',
          path: `/session-live-streams/${encodedAgent}/${encodedSession}`,
        });

        if (ENABLE_SESSION_DEBUG_LOGS) {
          console.log(`📥 [ChatDialog] Received response for ${targetSessionId}:`, {
            success: response?.success,
            eventsCount: Array.isArray(response.events) ? response.events.length : 0,
            snapshotsCount: response.snapshots ? Object.keys(response.snapshots).length : 0,
          });
        }

        const events = Array.isArray(response?.events) ? [...response.events] : [];
        let snapshotValues =
          response?.snapshots && typeof response.snapshots === 'object'
            ? Object.values(response.snapshots as Record<string, SessionLiveStreamSnapshot>)
            : [];

        if (ENABLE_SESSION_DEBUG_LOGS) {
          console.log(
            `🔍 [ChatDialog] Processing ${snapshotValues.length} snapshot(s) for ${targetSessionId}`
          );
        }

        const storeState = useSessionStreamingStore.getState();
        const endedSessions = storeState.endedSessions;

        let snapshotEntries = snapshotValues
          .map(snapshot => snapshotToLiveStreamEntry(snapshot, targetSessionId))
          .filter((entry): entry is LiveStreamEntry => Boolean(entry));

        // Always merge persisted state.json snapshots to recover ended streams
        // (handles cases where backend returns no snapshots).
        try {
          const assetPath = buildSessionAssetUrl(
            `/session-assets/${targetAgentId}/${targetSessionId}/live-streams/state.json`
          );
          const normalized = ensureRemoteAgentContext(assetPath ?? '');
          const response = await fetch(
            /^https?:\/\//i.test(normalized)
              ? normalized
              : getApiUrl(normalized.startsWith('/') ? normalized : `/${normalized}`),
            { credentials: 'include' }
          );
          if (response.ok) {
            const json = (await response.json()) as Record<string, SessionLiveStreamSnapshot>;
            const fallbackSnapshots = Object.values(json ?? {});
            if (fallbackSnapshots.length > 0) {
              const fallbackEntries = fallbackSnapshots
                .map(snapshot => snapshotToLiveStreamEntry(snapshot, targetSessionId))
                .filter((entry): entry is LiveStreamEntry => Boolean(entry));
              if (fallbackEntries.length > 0) {
                // Merge by streamId, preferring newer updatedAt
                const mergedMap = new Map<string, LiveStreamEntry>();
                snapshotEntries.forEach(entry => mergedMap.set(entry.streamId, entry));
                fallbackEntries.forEach(entry => {
                  const existing = mergedMap.get(entry.streamId);
                  if (
                    !existing ||
                    (typeof existing.updatedAt === 'number' &&
                      typeof entry.updatedAt === 'number' &&
                      entry.updatedAt > existing.updatedAt)
                  ) {
                    mergedMap.set(entry.streamId, entry);
                  }
                });
                snapshotEntries = Array.from(mergedMap.values());
                if (ENABLE_SESSION_DEBUG_LOGS) {
                  console.log(
                    `🔄 [ChatDialog] Merged ${fallbackEntries.length} snapshot(s) from state.json for ${targetSessionId}`
                  );
                }
              }
            }
          }
        } catch (fallbackError) {
          if (ENABLE_SESSION_DEBUG_LOGS) {
            console.warn(
              `[ChatDialog] Fallback snapshot merge failed for ${targetSessionId}:`,
              fallbackError
            );
          }
        }

        // If backend returned no snapshots, try loading persisted state.json directly
        if (snapshotEntries.length === 0) {
          try {
            const assetPath = buildSessionAssetUrl(
              `/session-assets/${targetAgentId}/${targetSessionId}/live-streams/state.json`
            );
            const normalized = ensureRemoteAgentContext(assetPath ?? '');
            const response = await fetch(
              /^https?:\/\//i.test(normalized)
                ? normalized
                : getApiUrl(normalized.startsWith('/') ? normalized : `/${normalized}`),
              { credentials: 'include' }
            );
            if (response.ok) {
              const json = (await response.json()) as Record<string, SessionLiveStreamSnapshot>;
              const fallbackSnapshots = Object.values(json ?? {});
              if (fallbackSnapshots.length > 0) {
                snapshotValues = fallbackSnapshots;
                snapshotEntries = fallbackSnapshots
                  .map(snapshot => snapshotToLiveStreamEntry(snapshot, targetSessionId))
                  .filter((entry): entry is LiveStreamEntry => Boolean(entry));
                if (ENABLE_SESSION_DEBUG_LOGS) {
                  console.log(
                    `🔄 [ChatDialog] Hydrated ${snapshotEntries.length} snapshot(s) from state.json fallback for ${targetSessionId}`
                  );
                }
              }
            }
          } catch (fallbackError) {
            if (ENABLE_SESSION_DEBUG_LOGS) {
              console.warn(
                `[ChatDialog] Fallback snapshot load failed for ${targetSessionId}:`,
                fallbackError
              );
            }
          }
        }

        if (snapshotEntries.length === 0) {
          const storeEntries = storeState.liveStreams[targetSessionId];
          if (storeEntries) {
            snapshotEntries = Object.values(storeEntries).map(entry => ({
              ...entry,
              status: entry.status === 'error' ? 'error' : 'ended',
              updatedAt: Date.now(),
            }));
          }
        }

        if (ENABLE_SESSION_DEBUG_LOGS) {
          console.log(
            `✅ [ChatDialog] Converted to ${snapshotEntries.length} stream entries for ${targetSessionId}`
          );
          if (snapshotEntries.length > 0) {
            console.log(
              `📋 [ChatDialog] Stream entries:`,
              snapshotEntries.map(e => ({ id: e.streamId, type: e.streamType, status: e.status }))
            );
          }
        }

        let appliedSnapshotState = false;

        if (snapshotEntries.length > 0) {
          const hasRunningEntry = snapshotEntries.some(
            entry => entry.status !== 'ended' && entry.status !== 'error'
          );

          snapshotEntries.forEach(entry => {
            storeState.updateLiveStream(targetSessionId, entry);
          });

          if (hasRunningEntry) {
            // Clear any stale "ended" flag so live events aren't dropped for active sessions
            useSessionStreamingStore.setState(state => ({
              endedSessions: (() => {
                if (!state.endedSessions[targetSessionId]) {
                  return state.endedSessions;
                }
                const nextEnded = { ...state.endedSessions };
                delete nextEnded[targetSessionId];
                return nextEnded;
              })(),
            }));
          } else {
            markSessionEnded(targetSessionId);
          }
          appliedSnapshotState = true;
        }

        if (events.length > 0) {
          events
            .sort((a, b) => {
              const aTime = typeof a.timestamp === 'number' ? a.timestamp : 0;
              const bTime = typeof b.timestamp === 'number' ? b.timestamp : 0;
              return aTime - bTime;
            })
            .forEach(event => {
              if (!event || typeof event.streamId !== 'string' || !event.streamId.trim()) {
                return;
              }
              storeState.ingestLiveStreamEvent(targetSessionId, event);
              appliedSnapshotState = true;
            });
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (!message.includes('404')) {
          console.warn('⚠️ Failed to hydrate live stream snapshots:', error);
        }
      } finally {
        liveStreamHydrationStateRef.current[targetSessionId] = {
          inflight: false,
          lastHydratedAt: Date.now(),
          hydratedOnce: true,
        };
      }
    },
    [api]
  );

  const hydrateSession = useCallback(
    async (targetSessionId: string, { force }: { force?: boolean } = {}) => {
      if (!targetSessionId) {
        return;
      }

      // Skip if already hydrated and not forcing
      if (!force && hydratedSessionsRef.current.has(targetSessionId)) {
        return;
      }

      // Skip if request is already inflight to prevent duplicate concurrent requests
      if (hydrationInflightRef.current[targetSessionId]) {
        console.log(
          `[ChatDialog] Skipping duplicate hydration request for session ${targetSessionId}`
        );
        return;
      }

      const sessionPath = resolveGetSessionPath(targetSessionId, agentId);
      if (!sessionPath) {
        return;
      }

      const attempts = hydrationRetryAttemptsRef.current[targetSessionId] ?? 0;
      const shouldDelay = force || attempts === 0;
      if (shouldDelay) {
        await new Promise(resolve => setTimeout(resolve, force ? 400 : 600));
      }

      // Mark as inflight
      hydrationInflightRef.current[targetSessionId] = true;

      try {
        const result = await api.call<{
          success: boolean;
          conversation: SessionConversation;
        }>({
          method: 'GET',
          path: sessionPath,
        });
        if (result.success && result.conversation) {
          hydratedSessionsRef.current.add(targetSessionId);
          hydrationRetryAttemptsRef.current[targetSessionId] = 0;
          initializeSessionFromConversation(result.conversation);
          const streamsAgentId = result.conversation.agentId ?? agentId;
          if (streamsAgentId) {
            void hydrateSessionLiveStreams(streamsAgentId, targetSessionId);
          }
          // Recent conversations are now managed via SSE streams
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (message.includes('404')) {
          // Session not yet persisted; allow future attempts
          hydratedSessionsRef.current.delete(targetSessionId);
          const currentAttempts = hydrationRetryAttemptsRef.current[targetSessionId] ?? 0;
          if (currentAttempts < 10) {
            hydrationRetryAttemptsRef.current[targetSessionId] = currentAttempts + 1;
            const retryDelay = Math.min(4000, 600 * (currentAttempts + 1));
            setTimeout(() => {
              void hydrateSession(targetSessionId, { force: true });
            }, retryDelay);
          }
          return;
        }

        // Handle 502/500 errors - don't retry tunnel errors, just wait for next poll
        const is5xxError =
          message.includes('502') || message.includes('500') || message.includes('Bad Gateway');
        if (is5xxError) {
          hydratedSessionsRef.current.delete(targetSessionId);
          hydrationRetryAttemptsRef.current[targetSessionId] = 0;
          // Don't retry - let the recording poll handle it naturally
          return;
        }

        console.warn('⚠️ Failed to hydrate session history:', error);
      } finally {
        // Always clear inflight flag when request completes
        hydrationInflightRef.current[targetSessionId] = false;
      }
    },
    [agentId, resolveGetSessionPath, hydrateSessionLiveStreams, initializeSessionFromConversation]
  );

  const prefillForkedLiveStreams = useCallback(
    (conversation: SessionConversation, sourceSessionId: string) => {
      if (!conversation || !sourceSessionId) {
        return;
      }

      const storeState = useSessionStreamingStore.getState();
      const existingStreams = storeState.liveStreams[sourceSessionId];
      if (existingStreams && Object.keys(existingStreams).length > 0) {
        return;
      }

      const entries: LiveStreamEntry[] = [];
      const coerceTimestamp = (value: Date | string | number | undefined): number => {
        if (value instanceof Date) {
          return value.getTime();
        }
        if (typeof value === 'number') {
          return value;
        }
        if (typeof value === 'string') {
          const parsed = new Date(value);
          if (!Number.isNaN(parsed.getTime())) {
            return parsed.getTime();
          }
        }
        return Date.now();
      };

      (conversation.toolExecutions ?? []).forEach(execution => {
        const metadata = (execution.metadata ?? undefined) as Record<string, unknown> | undefined;
        const payload: ToolStreamPayload = {
          id: execution.id,
          toolName: execution.toolName,
          arguments: execution.arguments,
          metadata,
        };

        const imageMedia = resolveImageMediaFromMetadata(metadata ?? null, execution.result);
        if (imageMedia) {
          const shouldPersistImageStream =
            (metadata &&
              (metadata['persistLiveStream'] === true ||
                metadata['persistStream'] === true ||
                metadata['persistLivestream'] === true ||
                metadata['keepStream'] === true)) ||
            false;
          if (!shouldPersistImageStream) {
            return;
          }
          const storedMedia = toStoreLiveStreamMedia(imageMedia.media);
          if (!storedMedia) {
            return;
          }

          const explicitStreamId =
            typeof metadata?.streamId === 'string' && metadata.streamId.trim().length > 0
              ? `${sourceSessionId}:snapshot:${metadata.streamId.trim()}`
              : undefined;

          const streamId = explicitStreamId || buildToolStreamId(sourceSessionId, payload);

          const timestampMs = coerceTimestamp(execution.timestamp);
          entries.push({
            streamId,
            title: imageMedia.title || execution.toolName || 'App Capture',
            media: storedMedia,
            streamType: 'app',
            createdAt: timestampMs,
            updatedAt: timestampMs,
            status: 'ended',
          });
          return;
        }

        if (shouldStreamToolEvent(execution.toolName, metadata)) {
          const hasInteractiveTerminalSession =
            typeof metadata?.terminalSessionId === 'string' &&
            metadata.terminalSessionId.trim().length > 0;
          if (!hasInteractiveTerminalSession) {
            return;
          }
        }
      });

      entries.forEach(entry => {
        updateLiveStream(sourceSessionId, entry);
      });

      // If we restored an interactive terminal stream, mark session active and leave running
      const metadataRecord = asRecord(conversation.metadata);
      const metadataTerminal = metadataRecord ? asRecord(metadataRecord['terminal']) : null;
      let terminalSessionId: string | undefined;
      const metadataTerminalSessionId =
        metadataTerminal && typeof metadataTerminal['terminalSessionId'] === 'string'
          ? (metadataTerminal['terminalSessionId'] as string)
          : null;
      if (metadataTerminalSessionId && metadataTerminalSessionId.trim().length > 0) {
        terminalSessionId = metadataTerminalSessionId;
      }
      if (!terminalSessionId) {
        const executionTerminal = conversation.toolExecutions?.find(
          exec =>
            exec.metadata?.terminalSessionId && typeof exec.metadata.terminalSessionId === 'string'
        );
        if (executionTerminal?.metadata?.terminalSessionId) {
          terminalSessionId = executionTerminal.metadata.terminalSessionId;
        }
      }

      if (terminalSessionId) {
        const trimmedTerminalId = terminalSessionId.trim();
        if (!trimmedTerminalId) {
          return;
        }
        const storeState = useSessionStreamingStore.getState();
        const terminalStream = storeState.liveStreams[sourceSessionId]?.[trimmedTerminalId];
      }
    },
    [agentId]
    // updateLiveStream is a Zustand store method and is stable
  );

  useEffect(() => {
    if (!isOpen || !forkSessionId) {
      return;
    }
    forkHydratedRef.current = false;
    setForkedFromSessionId(forkSessionId);
    setSessionId(prev => {
      if (prev && prev !== forkSessionId) {
        return prev;
      }
      return forkSessionId;
    });
    void hydrateSession(forkSessionId, { force: true });
  }, [forkSessionId, hydrateSession, isOpen]);

  // Hydrate live streams immediately when session ID is available
  // Don't wait for dialog to open - load streams eagerly for immediate display
  useEffect(() => {
    if (!forkSessionId || !agentId) {
      return;
    }
    void hydrateSessionLiveStreams(agentId, forkSessionId, { force: false });
  }, [forkSessionId, agentId, hydrateSessionLiveStreams]);

  // Also hydrate streams for regular (non-fork) sessions immediately
  useEffect(() => {
    if (!sessionId || !agentId || forkSessionId === sessionId) {
      return;
    }
    void hydrateSessionLiveStreams(agentId, sessionId, { force: false });
  }, [sessionId, agentId, forkSessionId, hydrateSessionLiveStreams]);

  useEffect(() => {
    if (!forkedFromSessionId || !currentSession) {
      return;
    }
    if (currentSession.id !== forkedFromSessionId) {
      return;
    }
    if (forkHydratedRef.current) {
      return;
    }
    prefillForkedLiveStreams(currentSession, forkedFromSessionId);
    forkHydratedRef.current = true;
  }, [currentSession, forkedFromSessionId, prefillForkedLiveStreams]);

  const resolveApproveToolPath = useCallback(
    (toolExecutionId: string, targetAgentId: string | null | undefined) => {
      if (!toolExecutionId || !targetAgentId) {
        return null;
      }
      const builder = sessionApiConfig?.buildApproveToolPath;
      if (builder) {
        try {
          const overridePath = builder(toolExecutionId, targetAgentId);
          if (overridePath && overridePath.trim().length > 0) {
            return overridePath;
          }
        } catch (error) {
          console.warn('⚠️ Failed to resolve custom approve tool path:', error);
        }
      }
      return `/agents/${encodeURIComponent(targetAgentId)}/tools/approval/${encodeURIComponent(
        toolExecutionId
      )}/approve`;
    },
    [sessionApiConfig]
  );

  const resolveRejectToolPath = useCallback(
    (toolExecutionId: string, targetAgentId: string | null | undefined) => {
      if (!toolExecutionId || !targetAgentId) {
        return null;
      }
      const builder = sessionApiConfig?.buildRejectToolPath;
      if (builder) {
        try {
          const overridePath = builder(toolExecutionId, targetAgentId);
          if (overridePath && overridePath.trim().length > 0) {
            return overridePath;
          }
        } catch (error) {
          console.warn('⚠️ Failed to resolve custom reject tool path:', error);
        }
      }
      return `/agents/${encodeURIComponent(targetAgentId)}/tools/approval/${encodeURIComponent(
        toolExecutionId
      )}/reject`;
    },
    [sessionApiConfig]
  );

  const resolveCancelStreamPath = useCallback(
    (streamId: string, targetAgentId: string | null): string | null => {
      if (!streamId) {
        return null;
      }
      const builder = sessionApiConfig?.buildCancelStreamPath;
      if (builder && targetAgentId) {
        try {
          const overridePath = builder(streamId, targetAgentId);
          if (overridePath && typeof overridePath === 'string') {
            return overridePath;
          }
        } catch {
          // Fall through to default
        }
      }
      return `/provider-invocations/streams/${encodeURIComponent(streamId)}/cancel`;
    },
    [sessionApiConfig]
  );

  const resolveCancelSessionPath = useCallback(
    (targetSessionId: string, targetAgentId: string | null): string | null => {
      if (!targetSessionId) {
        return null;
      }
      const builder = sessionApiConfig?.buildCancelSessionPath;
      if (builder && targetAgentId) {
        try {
          const overridePath = builder(targetSessionId, targetAgentId);
          if (overridePath && typeof overridePath === 'string') {
            return overridePath;
          }
        } catch (error) {
          console.warn('⚠️ Failed to resolve custom cancel session path:', error);
        }
      }
      const encodedSessionId = encodeURIComponent(targetSessionId);
      if (targetAgentId) {
        return `/provider-invocations/sessions/${encodedSessionId}/cancel?agentId=${encodeURIComponent(targetAgentId)}`;
      }
      return `/provider-invocations/sessions/${encodedSessionId}/cancel`;
    },
    [sessionApiConfig]
  );

  const resolvedAgentConfig = useMemo<Agent | AgentConfig | null>(() => {
    if (agentConfigOverride) {
      return agentConfigOverride;
    }
    return agentFromStore;
  }, [agentConfigOverride, agentFromStore]);

  const resolvedAgent = useMemo<ChatAgentSummary | null>(
    () => toAgentSummary(resolvedAgentConfig),
    [resolvedAgentConfig]
  );

  const agentSystemPrompt = useMemo(() => {
    if (!resolvedAgentConfig) {
      return '';
    }
    const prompt =
      typeof resolvedAgentConfig.systemPrompt === 'string' ? resolvedAgentConfig.systemPrompt : '';
    return prompt.trim();
  }, [resolvedAgentConfig]);

  const agentModelOverride = useMemo<string | null>(() => {
    if (!resolvedAgentConfig) {
      return null;
    }
    const value = (resolvedAgentConfig as { model?: unknown }).model;
    if (typeof value !== 'string') {
      return null;
    }
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }, [resolvedAgentConfig]);

  const effectiveModel = useMemo<string | null>(() => {
    const trimmedDefault =
      typeof defaultModel === 'string' && defaultModel.trim().length > 0
        ? defaultModel.trim()
        : null;
    return agentModelOverride ?? trimmedDefault ?? null;
  }, [agentModelOverride, defaultModel]);

  const normalizedExamplePhrases = useMemo<ExamplePhraseWithTags[]>(() => {
    return normalizeExamplePhraseList(resolvedAgent?.examplePhrases as any);
  }, [resolvedAgent?.examplePhrases]);

  const filteredExamplePhrases = useMemo<ExamplePhraseWithTags[]>(() => {
    if (!examplePhraseTagFilter) {
      return normalizedExamplePhrases;
    }
    return filterExamplePhrasesByTags(normalizedExamplePhrases, examplePhraseTagFilter);
  }, [normalizedExamplePhrases, examplePhraseTagFilter]);

  const examplePhrases = useMemo(
    () => examplePhrasesToStrings(filteredExamplePhrases),
    [filteredExamplePhrases]
  );

  useEffect(() => {
    if (!isOpen) {
      forkHydratedRef.current = false;
      setForkedFromSessionId(forkSessionId ?? null);
    }
  }, [isOpen, forkSessionId]);

  useEffect(() => {
    const wasOpen = previousIsOpenRef.current;
    previousIsOpenRef.current = isOpen;

    const targetSessionId =
      sessionIdRef.current ?? sessionId ?? initialSession?.id ?? storeSessionKey ?? null;

    if (isOpen && targetSessionId) {
      if (!wasOpen) {
        hydratedSessionsRef.current.delete(targetSessionId);
        void hydrateSession(targetSessionId, { force: true });
      } else if (!hydratedSessionsRef.current.has(targetSessionId)) {
        void hydrateSession(targetSessionId);
      }
      return;
    }

    if (!isOpen && wasOpen && targetSessionId) {
      hydratedSessionsRef.current.delete(targetSessionId);
    }
  }, [hydrateSession, initialSession?.id, isOpen, sessionId, storeSessionKey]);

  useEffect(() => {
    const wasOpen = streamHydrationOpenRef.current;
    streamHydrationOpenRef.current = isOpen;

    if (!isOpen || wasOpen) {
      return;
    }

    const targetSessionId =
      sessionIdRef.current ?? sessionId ?? initialSession?.id ?? storeSessionKey ?? null;
    const targetAgentId = resolvedAgent?.id ?? agentId ?? null;

    if (!targetSessionId || !targetAgentId) {
      return;
    }

    void hydrateSessionLiveStreams(targetAgentId, targetSessionId, { force: true });
  }, [
    agentId,
    hydrateSessionLiveStreams,
    initialSession?.id,
    isOpen,
    resolvedAgent?.id,
    sessionId,
    storeSessionKey,
  ]);

  // Note: We do NOT abort streams on unmount or dialog close
  // Sessions should continue running in the background until the user explicitly stops them

  useEffect(() => {
    if (!isOpen || !initialSession) {
      return;
    }

    initializeSessionFromConversation(initialSession);
    setSessionId(initialSession.id);
  }, [initialSession, isOpen, initializeSessionFromConversation]);

  useEffect(() => {
    if (!isOpen) {
      return;
    }
    const targetSessionId = initialSession?.id || sessionId;
    if (!targetSessionId || !agentId) {
      return;
    }

    const hasMessages = (currentSession?.messages?.length ?? 0) > 0;
    const hasTools = (currentSession?.toolExecutions?.length ?? 0) > 0;
    if (hasMessages || hasTools) {
      hydratedSessionsRef.current.add(targetSessionId);
      return;
    }

    void hydrateSession(targetSessionId);
  }, [
    agentId,
    currentSession?.messages?.length,
    currentSession?.toolExecutions?.length,
    hydrateSession,
    initialSession?.id,
    isOpen,
    sessionId,
  ]);

  // Update streaming store title when session is hydrated
  useEffect(() => {
    if (!isOpen || !currentSession?.id || !currentSession?.title) {
      return;
    }
    const targetSessionId = currentSession.id;
    const title = currentSession.title;
  }, [isOpen, currentSession?.id, currentSession?.title]);

  const resetAndClose = useCallback(() => {
    setMessage('');
    setErrorBanner(null);
    onClose();
  }, [onClose]);

  const handleApproveTool = useCallback(
    async (toolExecutionId: string) => {
      if (!pendingToolApproval) return;
      const targetSessionId = sessionIdRef.current ?? storeSessionKey ?? null;
      try {
        setApprovingToolId(toolExecutionId);
        setPendingToolApproval(prev => {
          const next =
            prev && prev.id === toolExecutionId ? { ...prev, status: 'approved' as const } : prev;
          return next;
        });
        const path = resolveApproveToolPath(toolExecutionId, agentId);
        if (!path) {
          throw new Error('Unable to resolve approval endpoint');
        }
        await api.call({
          method: 'POST',
          path,
        });
        // Don't clear pendingToolApproval here - wait for paused_action_resolved event
        // setPendingToolApproval(null);
        // setApprovingToolId(null);

        // Set a timeout to clear the approving state if no event is received
        // This handles cases where the event fails to arrive (network issues, backend errors, etc.)
        if (approvalTimeoutRef.current) {
          clearTimeout(approvalTimeoutRef.current);
        }
        approvalTimeoutRef.current = setTimeout(() => {
          console.warn(
            '⚠️ [ChatDialogController] Approval timeout - no paused_action_resolved event received'
          );
          setApprovingToolId(null);
          setPendingToolApproval(null);
          showError(
            'Tool execution timed out. The approval may have been processed but no response was received.'
          );
        }, 60000); // 60 second timeout

        info('Tool approved. Waiting for results…');
      } catch (error) {
        console.error('❌ Failed to approve tool', error);
        showError('Unable to approve tool. Please try again.');
        setPendingToolApproval(prev => {
          const next =
            prev && prev.id === toolExecutionId ? { ...prev, status: 'pending' as const } : prev;
          return next;
        });
        setApprovingToolId(null);
        if (approvalTimeoutRef.current) {
          clearTimeout(approvalTimeoutRef.current);
          approvalTimeoutRef.current = null;
        }
      }
    },
    [agentId, info, pendingToolApproval, resolveApproveToolPath, showError, storeSessionKey]
  );

  const handleRejectTool = useCallback(
    async (toolExecutionId: string) => {
      if (!pendingToolApproval) return;
      const targetSessionId = sessionIdRef.current ?? storeSessionKey ?? null;
      try {
        setPendingToolApproval(null);
        const path = resolveRejectToolPath(toolExecutionId, agentId);
        if (!path) {
          throw new Error('Unable to resolve rejection endpoint');
        }
        await api.call({
          method: 'POST',
          path,
          body: { reason: 'User rejected the request.' },
        });
        info('Tool rejected. You can continue with a follow-up message.');
      } catch (error) {
        console.error('❌ Failed to reject tool', error);
        showError('Unable to reject tool. Please try again.');
      }
    },
    [
      agentId,
      info,
      pendingToolApproval,
      pruneToolStreams,
      resolveRejectToolPath,
      showError,
      storeSessionKey,
    ]
  );

  const processStreamEvent = useCallback(
    (event: StreamEvent, context: { sessionId: string; markAsActive?: boolean }) => {
      const trackedSessionId = context.sessionId;
      if (!trackedSessionId) {
        return;
      }

      recordServerTiming(event, trackedSessionId);

      if (event.type === 'queued_messages_updated') {
        const payload = (event as Record<string, any>)?.data ?? {};
        const items = Array.isArray(payload?.items)
          ? (payload.items as SessionQueuedMessage[])
          : undefined;
        if (items) {
          setQueuedMessages(items);
        }
        if (typeof payload?.pendingCount === 'number') {
          setQueuedPendingCount(payload.pendingCount as number);
        }
        return;
      }

      // Handle message stream end - model finished generating
      if (event.type === 'message_stream_end') {
        if (ENABLE_SESSION_DEBUG_LOGS) {
          if (ENABLE_SESSION_DEBUG_LOGS) {
            sessionDebugLog(
              '✅ [ChatDialogController] Message stream ended - awaiting completion event'
            );
          }
        }
        const pendingApprovals = (event as { pendingApprovals?: unknown }).pendingApprovals;
        if (Array.isArray(pendingApprovals) && pendingApprovals.length > 0) {
          setLoading(false);
        }
        // Note: Don't set loading=false here - the session may still have pending tool executions.
        // The session_stop event will properly mark the session as complete.
        return;
      }

      // Handle stop event
      if (event.type === 'session_stop' || event.type === 'stopped') {
        // Always log session_stop for debugging
        console.log('🛑 [ChatDialogController] Session stopped - setting loading=false');
        if (ENABLE_SESSION_DEBUG_LOGS) {
          sessionDebugLog('🛑 [ChatDialogController] Session stopped');
        }
        setLoading(false);
        markSessionEnded(trackedSessionId);
        pruneToolStreams(trackedSessionId);

        const streamingStore = useSessionStreamingStore.getState();
        const existingStreams = streamingStore.liveStreams[trackedSessionId];
        const shouldPollForRecordings = (() => {
          let needsPoll = sessionHasPendingRecordings(existingStreams);
          if (!needsPoll && hadLiveStreamsRef.current) {
            needsPoll = true;
          }
          return needsPoll;
        })();
        setRecordingPollActive(shouldPollForRecordings);
        if (!shouldPollForRecordings && recordingPollRef.current) {
          clearTimeout(recordingPollRef.current);
          recordingPollRef.current = null;
        }

        if (existingStreams) {
          Object.values(existingStreams).forEach(entry => {
            if (!entry) {
              return;
            }
            const nextStatus = entry.status === 'error' ? 'error' : 'ended';
            if (entry.status !== nextStatus) {
              // Don't update updatedAt when just changing status - this preserves stream order
              streamingStore.updateLiveStream(trackedSessionId, {
                ...entry,
                status: nextStatus,
              });
            }
          });
        }
        setStreamingOutput('');

        setCurrentSession(prev => (prev ? { ...prev, lastActivity: new Date() } : prev));

        // Hydrate session first, then streams after backend finalization completes
        void hydrateSession(trackedSessionId, { force: true }).then(() => {
          const envelopeAgentId =
            typeof (event as any)?.agentId === 'string' && (event as any).agentId.trim().length > 0
              ? (event as any).agentId.trim()
              : null;
          const streamsAgentId = envelopeAgentId ?? resolvedAgent?.id ?? agentId ?? null;
          if (streamsAgentId) {
            void hydrateSessionLiveStreams(streamsAgentId, trackedSessionId, { force: true });
          }
        });
        // Backend manages completion status via SSE
        return;
      }

      if (event.type === 'live_stream_event') {
        const envelope = event as unknown as {
          event?: LiveStreamEvent | null;
          sessionId?: string | null;
          agentId?: string | null;
        };
        const liveEvent = envelope?.event;
        if (!liveEvent) {
          return;
        }

        const targetSessionId =
          typeof envelope?.sessionId === 'string' && envelope.sessionId.trim().length > 0
            ? envelope.sessionId.trim()
            : trackedSessionId;
        if (!targetSessionId || targetSessionId !== trackedSessionId) {
          return;
        }

        const envelopeAgentId =
          typeof envelope?.agentId === 'string' && envelope.agentId.trim().length > 0
            ? envelope.agentId.trim()
            : undefined;

        if (ENABLE_TERMINAL_STREAM_CONTROLLER_LOGS && isTerminalLiveStreamEvent(liveEvent)) {
          terminalControllerLog('Live terminal event received', {
            sessionId: targetSessionId,
            streamId: liveEvent.streamId,
            eventType: liveEvent.type,
            frameLength: typeof liveEvent.frame === 'string' ? liveEvent.frame.length : 0,
            status: liveEvent.status,
          });
        }

        useSessionStreamingStore
          .getState()
          .ingestLiveStreamEvent(targetSessionId, liveEvent, envelopeAgentId);

        if (ENABLE_TERMINAL_STREAM_CONTROLLER_LOGS && isTerminalLiveStreamEvent(liveEvent)) {
          const sessionStreams =
            useSessionStreamingStore.getState().liveStreams[targetSessionId] ?? {};
          const storedEntry = liveEvent.streamId ? sessionStreams[liveEvent.streamId] : undefined;
          terminalControllerLog('Live terminal event stored', {
            sessionId: targetSessionId,
            streamId: liveEvent.streamId,
            hasEntry: Boolean(storedEntry),
            mediaKind: storedEntry?.media?.kind,
            textLength:
              storedEntry?.media?.kind === 'text'
                ? (storedEntry.media.text?.length ?? 0)
                : undefined,
            status: storedEntry?.status,
            knownStreamIds: Object.keys(sessionStreams),
          });
        }
        return;
      }

      // Browser and desktop stream events are handled via live_stream_event envelopes.

      if (!hideToolEvents && event.type === 'tool_start') {
        if (!event.data || typeof event.data !== 'object') {
          return;
        }
        const toolData = event.data as ToolStreamPayload & {
          id?: string;
          timestamp?: string | number;
          toolName?: string;
          requiresApproval?: boolean;
        };

        const executionId = deriveToolExecutionId(trackedSessionId, toolData);
        if (!toolData.id) {
          toolData.id = executionId;
        }
        if (!toolData.metadata || typeof toolData.metadata !== 'object') {
          toolData.metadata = {};
        }
        const startMetadata = toolData.metadata as Record<string, unknown>;
        if (typeof startMetadata.callId !== 'string' || !(startMetadata.callId as string).trim()) {
          startMetadata.callId = executionId;
        }
        startMetadata.isExecuting = true;

        appendToolStreamUpdate({
          sessionId: trackedSessionId,
          payload: toolData,
          phase: 'start',
          updateLiveStream,

          allowTerminalStreaming: streamPreferences.terminal,
        });

        const eventTimestamp = parseEventTimestamp(event.timestamp ?? Date.now());
        updateToolExecutionRecord(trackedSessionId, executionId, previous => {
          const metadata =
            (toolData.metadata && typeof toolData.metadata === 'object'
              ? (toolData.metadata as Record<string, unknown>)
              : {}) || {};
          metadata.isExecuting = true;
          return {
            id: executionId,
            toolName: toolData.toolName || toolData.name || previous?.toolName || 'tool',
            arguments: (toolData.arguments as Record<string, any>) ?? previous?.arguments ?? {},
            result: previous?.result ?? null,
            isError: previous?.isError ?? false,
            timestamp: eventTimestamp,
            filePath: previous?.filePath ?? '',
            metadata: {
              ...(previous?.metadata ?? {}),
              ...metadata,
            },
            requiresApproval:
              toolData.requiresApproval === true ||
              (toolData.metadata?.requiresApproval as boolean) === true ||
              previous?.requiresApproval === true,
            approvalStatus:
              toolData.requiresApproval === true
                ? 'pending'
                : (previous?.approvalStatus ?? undefined),
          };
        });
        return;
      }

      if (
        !hideToolEvents &&
        (event.type === 'tool_complete' ||
          event.type === 'tool_error' ||
          event.type === 'tool_result')
      ) {
        if (!event.data || typeof event.data !== 'object') {
          return;
        }
        const phase = event.type === 'tool_error' ? 'error' : 'complete';
        const toolData = event.data as ToolStreamPayload & {
          id?: string;
          result?: unknown;
          error?: string;
        };

        const executionId = deriveToolExecutionId(trackedSessionId, toolData);
        if (!toolData.id) {
          toolData.id = executionId;
        }
        if (!toolData.metadata || typeof toolData.metadata !== 'object') {
          toolData.metadata = {};
        }
        const completionMetadata = toolData.metadata as Record<string, unknown>;
        if (
          typeof completionMetadata.callId !== 'string' ||
          !(completionMetadata.callId as string).trim()
        ) {
          completionMetadata.callId = executionId;
        }
        completionMetadata.isExecuting = false;
        appendToolStreamUpdate({
          sessionId: trackedSessionId,
          payload: toolData,
          phase,
          result: toolData.result,
          errorText: typeof toolData.error === 'string' ? toolData.error : undefined,
          updateLiveStream,

          allowTerminalStreaming: streamPreferences.terminal,
        });

        const eventTimestamp = parseEventTimestamp(event.timestamp ?? Date.now());
        const errorText = typeof toolData.error === 'string' ? toolData.error : undefined;

        updateToolExecutionRecord(trackedSessionId, executionId, previous => {
          const baseMetadata =
            (toolData.metadata && typeof toolData.metadata === 'object'
              ? (toolData.metadata as Record<string, unknown>)
              : {}) || {};

          const mergedMetadata = {
            ...(previous?.metadata ?? {}),
            ...baseMetadata,
          } as Record<string, unknown>;
          if (errorText) {
            mergedMetadata.errorText = errorText;
            if (/timed out/i.test(errorText)) {
              mergedMetadata.timedOut = true;
            }
          }
          mergedMetadata.isExecuting = false;

          const reportedResult =
            toolData.result && typeof toolData.result === 'object'
              ? (toolData.result as { isError?: boolean | null })
              : null;
          if (reportedResult?.isError) {
            mergedMetadata.reportedError = true;
          }

          const requiresApprovalParam =
            toolData.requiresApproval === true ||
            (toolData.metadata?.requiresApproval as boolean) === true;

          const baseRecord: ToolExecutionRecord = previous ?? {
            id: executionId,
            toolName: toolData.toolName || toolData.name || 'tool',
            arguments: (toolData.arguments as Record<string, any>) ?? {},
            result: null,
            isError: false,
            timestamp: eventTimestamp,
            filePath: '',
            metadata: mergedMetadata,
            requiresApproval: requiresApprovalParam,
            approvalStatus: requiresApprovalParam ? 'pending' : undefined,
          };

          const resultText = extractToolOutputText(toolData.result ?? baseRecord.result);
          const nextIsError =
            phase === 'error' ||
            previous?.isError === true ||
            Boolean(errorText) ||
            Boolean(mergedMetadata.timedOut) ||
            Boolean(reportedResult?.isError);

          return {
            ...baseRecord,
            toolName: toolData.toolName || toolData.name || baseRecord.toolName,
            arguments: (toolData.arguments as Record<string, any>) ?? baseRecord.arguments,
            result: toolData.result ?? baseRecord.result ?? resultText,
            isError: nextIsError,
            timestamp: eventTimestamp,
            metadata: mergedMetadata,
            requiresApproval: baseRecord.requiresApproval || requiresApprovalParam,
            approvalStatus:
              baseRecord.requiresApproval || requiresApprovalParam
                ? nextIsError
                  ? 'rejected'
                  : 'approved'
                : baseRecord.approvalStatus,
          };
        });

        // Don't set loading=false here! The session may still be running.
        // Tool completion doesn't mean the session is done - there could be more tools
        // or the agent could still be processing. Only session_stop should end loading.
        return;
      }

      if (event.type === 'paused_action_created') {
        if (ENABLE_SESSION_DEBUG_LOGS) {
          sessionDebugLog(() => [
            '📥 [ChatDialogController] Received paused_action_created SSE event:',
            {
              event,
              sessionId: trackedSessionId,
            },
          ]);
        }
        if (!event.data || typeof event.data !== 'object') {
          console.warn('⚠️ [ChatDialogController] paused_action_created with invalid data:', event);
          return;
        }
        const rawPausedAction = event.data as SessionPausedAction;
        const pausedAction: SessionPausedAction = {
          ...rawPausedAction,
          createdAt: ensureDate(rawPausedAction.createdAt),
          updatedAt: rawPausedAction.updatedAt ? ensureDate(rawPausedAction.updatedAt) : undefined,
        };
        if (ENABLE_SESSION_DEBUG_LOGS) {
          sessionDebugLog(() => [
            '✋ [ChatDialogController] Tool approval requested:',
            {
              actionId: pausedAction.id,
              toolName: pausedAction.tool?.name,
              status: pausedAction.status,
              sessionId: trackedSessionId,
              willSetPendingApproval: true,
            },
          ]);
        }
        setPendingToolApproval(pausedAction);
        if (ENABLE_SESSION_DEBUG_LOGS) {
          sessionDebugLog('✅ [ChatDialogController] Set pendingToolApproval state');
        }
        return;
      }

      if (event.type === 'paused_action_resolved') {
        if (ENABLE_SESSION_DEBUG_LOGS) {
          sessionDebugLog(() => [
            '📥 [ChatDialogController] Received paused_action_resolved SSE event:',
            {
              event,
              sessionId: trackedSessionId,
            },
          ]);
        }

        // Clear the approval timeout since we received the event
        if (approvalTimeoutRef.current) {
          clearTimeout(approvalTimeoutRef.current);
          approvalTimeoutRef.current = null;
        }

        // Update tool execution approval status based on resolution
        if (event.data && typeof event.data === 'object') {
          const eventData = event.data as SessionPausedAction;
          const resolvedAction: SessionPausedAction = {
            ...eventData,
            createdAt: ensureDate(eventData.createdAt),
            updatedAt: eventData.updatedAt ? ensureDate(eventData.updatedAt) : undefined,
          };

          const toolExecutionId = resolvedAction.id;
          const resolvedStatus = resolvedAction.status; // 'approved' or 'rejected'

          if (ENABLE_SESSION_DEBUG_LOGS) {
            sessionDebugLog(() => [
              '✅ [ChatDialogController] Updating tool execution approval status:',
              {
                toolExecutionId,
                resolvedStatus,
                hasResult: !!(resolvedAction as any).result,
                hasReason: !!(resolvedAction as any).reason,
              },
            ]);
          }
        }

        setPendingToolApproval(null);
        setApprovingToolId(null);
        if (ENABLE_SESSION_DEBUG_LOGS) {
          sessionDebugLog('✅ [ChatDialogController] Cleared pendingToolApproval state');
        }
        return;
      }

      if (event.type === 'session_paused') {
        // Session has been paused for approval - keep it active but don't close connection
        if (ENABLE_SESSION_DEBUG_LOGS) {
          sessionDebugLog(() => [
            '⏸️ [ChatDialogController] Session paused for approval:',
            {
              sessionId: trackedSessionId,
              pendingApprovals: event.pendingApprovals,
            },
          ]);
        }
        // Don't call markComplete - keep session active for approval workflow
        return;
      }

      if (event.type === 'output' || event.type === 'error_output') {
        const chunk =
          typeof event.data === 'string'
            ? event.data.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
            : '';
        if (chunk) {
          updateStreamingOutput(prev => (prev ? `${prev}${chunk}` : chunk));
        }
        return;
      }

      if (event.type === 'message_added') {
        const messageSource = event.message ?? event.data;
        if (!messageSource || typeof messageSource !== 'object') return;
        const message = messageSource as {
          role?: string;
          content?: unknown;
          timestamp?: string | number;
        };
        const rawContent = message.content;
        const rawRole = typeof message.role === 'string' ? message.role.toLowerCase() : 'assistant';
        const normalizedRole: 'assistant' | 'system' | 'user' =
          rawRole === 'user' || rawRole === 'system' ? rawRole : 'assistant';
        let normalizedContent: string;
        if (typeof message.content === 'string') {
          normalizedContent = message.content;
        } else if (message.content != null) {
          try {
            normalizedContent = JSON.stringify(message.content, null, 2);
          } catch {
            normalizedContent = String(message.content);
          }
        } else {
          normalizedContent = '';
        }

        if (Array.isArray(rawContent)) {
          rawContent.forEach(entry => {
            if (!entry || typeof entry !== 'object') {
              return;
            }
            const record = entry as Record<string, unknown>;
            if (record.type === 'tool_result' && typeof record.tool_use_id === 'string') {
              const toolResultContent = (record.content as unknown[]) ?? [];
              const textFragments: string[] = [];
              toolResultContent.forEach(fragment => {
                if (!fragment || typeof fragment !== 'object') {
                  return;
                }
                const piece = fragment as { type?: unknown; text?: unknown };
                if (typeof piece.text === 'string' && piece.text.trim().length > 0) {
                  textFragments.push(piece.text.trim());
                }
              });
              const combinedText = textFragments.join('\n');
              const lowerCombined = combinedText.toLowerCase();
              const isFailure =
                lowerCombined.includes('tool execution failed') ||
                lowerCombined.includes('timed out');
              if (isFailure) {
                updateToolExecutionRecord(trackedSessionId, record.tool_use_id, previous => {
                  const metadata = {
                    ...(previous?.metadata ?? {}),
                    providerErrorText: combinedText,
                  } as Record<string, unknown>;
                  if (lowerCombined.includes('timed out')) {
                    metadata.timedOut = true;
                  }
                  return {
                    ...(previous ?? {
                      id: record.tool_use_id as string,
                      toolName: typeof record.tool_name === 'string' ? record.tool_name : 'tool',
                      arguments: {},
                      result: null,
                      isError: true,
                      timestamp: new Date(),
                      filePath: '',
                      metadata,
                      requiresApproval: false,
                      approvalStatus: undefined,
                    }),
                    metadata,
                    isError: true,
                  } as ToolExecutionRecord;
                });
              }
            }
          });
        }
        if (normalizedRole === 'user') {
          normalizedContent = stripSystemPromptPrefix(normalizedContent);
        }
        if (normalizedRole === 'assistant') {
          updateStreamingOutput(() => '');
        }

        // Add message to current conversation
        const newMessage: SessionMessage = {
          role: normalizedRole,
          content: normalizedContent,
          timestamp: message.timestamp ? new Date(message.timestamp) : new Date(),
        };

        setCurrentSession(prev => {
          if (!prev) return prev;
          return {
            ...prev,
            messages: [...prev.messages, newMessage],
            lastActivity: newMessage.timestamp,
          };
        });
      }
    },
    [
      hideToolEvents,
      streamPreferences.terminal,
      updateLiveStream,
      updateStreamingOutput,
      recordServerTiming,
      hydrateSessionLiveStreams,
      agentId,
      updateToolExecutionRecord,
      hydrateSession,
      resolvedAgent?.id,
      markSessionEnded,
    ]
  );

  // No reconnection logic needed - SSE events flow automatically
  // Backend broadcasts all events to all connected clients

  const handleStream = useCallback(
    async (payload: {
      message: string;
      suppressUserMessageLog?: boolean;
      recordUserMessage?: boolean;
      attachments?: AttachmentPayload[] | null;
    }) => {
      const {
        message: userMessage,
        suppressUserMessageLog = false,
        recordUserMessage = true,
        attachments,
      } = payload;
      const trimmed = userMessage.trim();
      if (!trimmed) {
        return;
      }

      const messageWithSystemPrompt = trimmed;

      const shouldRecordUser = recordUserMessage !== false;
      setLoading(true);
      setErrorBanner(null);

      let existingSessionId = sessionId || currentSession?.id || null;
      if (forkedFromSessionId && existingSessionId === forkedFromSessionId) {
        existingSessionId = null;
      }
      let resolvedSessionId: string | null = existingSessionId;
      let sourceSession = currentSession;

      if (!resolvedSessionId) {
        try {
          const initPath = resolveInitSessionPath(agentId, provider);
          if (!initPath) {
            throw new Error('Unable to resolve session initialisation endpoint');
          }
          const init = await api.call<{
            success: boolean;
            sessionId?: string;
            provider?: string;
            model?: string | null;
          }>({
            method: 'POST',
            path: initPath,
            body: {
              provider,
              ...(effectiveModel ? { model: effectiveModel } : {}),
              ...(normalizedSessionContext ? { context: normalizedSessionContext } : {}),
            },
          });

          if (!(init?.success && typeof init.sessionId === 'string' && init.sessionId.trim())) {
            throw new Error('Unable to create session');
          }

          resolvedSessionId = init.sessionId.trim();
          sourceSession = {
            id: resolvedSessionId,
            agentId,
            agentName: resolvedAgent?.name ?? agentId,
            sessionPath: '',
            startTime: new Date(),
            lastActivity: new Date(),
            title: trimmed.substring(0, 60),
            messages: [],
            toolExecutions: [],
            metadata: {
              provider,
              ...(effectiveModel ? { model: effectiveModel } : {}),
            },
            pausedAction: null,
          };
          sessionIdRef.current = resolvedSessionId;
          setSessionId(resolvedSessionId);
          initializeSessionFromConversation(sourceSession);
          if (forkedFromSessionId && forkedFromSessionId !== resolvedSessionId) {
            clearLiveStream(forkedFromSessionId);
          }
          setForkedFromSessionId(null);
          forkHydratedRef.current = false;
        } catch (error) {
          console.error('❌ Failed to initialise session', error);
          setLoading(false);
          showError(
            error instanceof Error ? error.message : 'Unable to start session. Please try again.'
          );
          return;
        }
      }

      if (!resolvedSessionId) {
        setLoading(false);
        return;
      }

      const controller = new AbortController(); // For HTTP request cancellation only
      activeStreamControllerRef.current = controller;
      setIsStreamActive(true);

      const uiAttachments =
        attachments && attachments.length > 0
          ? attachments.map(attachment => ({
              name: attachment.name,
              mimeType: attachment.mimeType,
              size: attachment.size,
              sessionAssetUri: attachment.sessionAssetUri,
              relativePath: attachment.relativePath,
              localUri: attachment.localUri,
            }))
          : null;

      const userMessageRecord: SessionMessage | null = shouldRecordUser
        ? ({
            role: 'user',
            content: trimmed,
            timestamp: new Date(),
            ...(uiAttachments && uiAttachments.length > 0 ? { attachments: uiAttachments } : {}),
          } as SessionMessage)
        : null;
      if (userMessageRecord) {
        ensureClientMessageId(userMessageRecord);
      }

      const baseMessages = sourceSession?.messages ?? [];
      const nextMessages = shouldRecordUser ? [...baseMessages, userMessageRecord!] : baseMessages;

      const fallbackTitle = trimmed.substring(0, 60);
      const baseSession: SessionConversation = sourceSession
        ? {
            ...sourceSession,
            messages: nextMessages,
            lastActivity: new Date(),
            title: shouldRecordUser ? fallbackTitle : sourceSession.title,
          }
        : {
            id: resolvedSessionId,
            agentId,
            agentName: resolvedAgent?.name ?? agentId,
            sessionPath: '',
            startTime: new Date(),
            lastActivity: new Date(),
            title: shouldRecordUser ? fallbackTitle : fallbackTitle || 'Session',
            messages: nextMessages,
            toolExecutions: [],
            pausedAction: null,
            metadata: {
              provider,
              ...(effectiveModel ? { model: effectiveModel } : {}),
            },
          };

      if (userMessageRecord) {
        const existingPending = pendingClientMessagesRef.current[resolvedSessionId] ?? [];
        pendingClientMessagesRef.current[resolvedSessionId] = [
          ...existingPending,
          userMessageRecord,
        ];
      }

      if (shouldRecordUser || !currentSession) {
        initializeSessionFromConversation(baseSession);
      }
      updateStreamingOutput(() => '');

      const handleError = (error: unknown) => {
        const domExceptionCtor: typeof DOMException | undefined =
          typeof DOMException !== 'undefined' ? DOMException : undefined;
        const isAbortError =
          (domExceptionCtor && error instanceof domExceptionCtor && error.name === 'AbortError') ||
          (error instanceof Error && error.name === 'AbortError');

        if (isAbortError) {
          if (ENABLE_SESSION_DEBUG_LOGS) {
            sessionDebugLog('ℹ️ [ChatDialogController] Stream cancelled by user');
          }
          updateStreamingOutput(() => '');
          setErrorBanner(null);
          return;
        }

        console.error('❌ Stream error', error);
        const message =
          error instanceof Error ? error.message : 'Agent reported an error while processing.';
        setErrorBanner(message);
        updateStreamingOutput(() => '');
      };

      const processEventWrapper = (event: StreamEvent) => {
        try {
          const signature = serializeEvent(event);
          if (signature) {
            const buffer =
              liveProcessedEventBufferRef.current[resolvedSessionId!] ?? new Set<string>();
            buffer.add(signature);
            while (buffer.size > 500) {
              const iterator = buffer.values();
              const first = iterator.next();
              if (first.done || !first.value) {
                break;
              }
              buffer.delete(first.value);
            }
            liveProcessedEventBufferRef.current[resolvedSessionId!] = buffer;
          }
          processStreamEvent(event, { sessionId: resolvedSessionId! });
        } catch (error) {
          handleError(error);
        }
      };

      // No cleanup needed - backend manages session lifecycle via SSE
      try {
        const shouldEnableDesktopStream = streamPreferences.app || streamPreferences.desktop;

        await streamProviderInvocation({
          agentId,
          body: {
            provider,
            query: messageWithSystemPrompt,
            ...(attachments && attachments.length > 0
              ? {
                  attachments: attachments.map(attachment => ({
                    name: attachment.name,
                    mimeType: attachment.mimeType,
                    size: attachment.size,
                    base64: attachment.base64,
                  })),
                }
              : {}),
            sessionId: resolvedSessionId,
            ...(effectiveModel ? { model: effectiveModel } : {}),
            suppressUserMessageLog,
            enableBrowserStream: streamPreferences.browser,
            enableDesktopStream: shouldEnableDesktopStream,
            enableBrowserStreaming: streamPreferences.browser,
            enableDesktopStreaming: shouldEnableDesktopStream,
          },
          signal: controller.signal,
          onStart: streamId => {
            activeStreamIdRef.current = streamId;
          },
          onEvent: processEventWrapper,
        });
        await hydrateSession(resolvedSessionId, { force: true });

        // Backend manages session completion via SSE
      } catch (error) {
        handleError(error);
        // Backend manages session completion via SSE
      } finally {
        if (activeStreamControllerRef.current === controller) {
          activeStreamControllerRef.current = null;
        }
        setIsStreamActive(false);
      }
    },
    [
      resolvedAgent?.name,
      agentId,
      currentSession,

      hydrateSession,
      processStreamEvent,
      provider,
      sessionId,
      forkedFromSessionId,
      showError,
      streamPreferences.browser,
      streamPreferences.app,
      streamPreferences.desktop,
      streamPreferences.terminal,
      onAutoLaunchComplete,
      resolveInitSessionPath,
      clearLiveStream,
      agentSystemPrompt,
      initializeSessionFromConversation,
      effectiveModel,
    ]
  );

  const handleSendMessage = useCallback(
    async (options?: { attachment?: AttachmentPayload | null }) => {
      const trimmed = message.trim();
      if (!trimmed) return;

      const attachments = options?.attachment ? [options.attachment] : undefined;

      setMessage('');
      await handleStream({
        message: ensureAskPrefix(resolvedAgent?.name ?? agentId, trimmed),
        attachments,
      });
    },
    [resolvedAgent?.name, agentId, handleStream, message]
  );

  const handleQueueMessage = useCallback(async () => {
    const trimmed = message.trim();
    if (!trimmed) {
      return;
    }

    const activeSessionId = sessionIdRef.current ?? sessionId ?? currentSession?.id ?? null;
    if (!activeSessionId) {
      showError('Start the session before adding items to the checklist.');
      return;
    }

    setQueueSubmitting(true);
    try {
      // Use context-aware path: IPC routes don't have remote-access prefix
      const isElectron = typeof window !== 'undefined' && !!(window as any).electronAPI;
      const basePath = `/provider-invocations/sessions/${encodeURIComponent(activeSessionId)}/queue`;
      const path = isElectron
        ? basePath
        : REMOTE_ACCESS_ROUTES.user.sessionQueue.replace(
            ':sessionId',
            encodeURIComponent(activeSessionId)
          );
      await api.call({
        method: 'POST',
        path,
        body: {
          agentId,
          message: trimmed,
        },
      });
      setMessage('');
      info('Added to checklist');
      await refreshQueuedMessages(activeSessionId);
    } catch (error) {
      console.error('❌ [ChatDialog] Failed to enqueue checklist message:', error);
      showError('Failed to queue message. Please try again.');
    } finally {
      setQueueSubmitting(false);
    }
  }, [
    agentId,
    api,
    currentSession?.id,
    info,
    message,
    refreshQueuedMessages,
    sessionId,
    sessionIdRef,
    showError,
  ]);

  useEffect(() => {
    if (!isOpen || !autoLaunch || autoLaunchTriggeredRef.current) {
      return;
    }
    const initial = initialMessageRef.current.trim();
    if (!initial) {
      return;
    }
    autoLaunchTriggeredRef.current = true;
    void handleStream({ message: initial });
  }, [autoLaunch, handleStream, isOpen]);

  const liveStreams = useMemo(() => {
    const resolveActivityTimestamp = (entry: LiveStreamEntry): number => {
      if (typeof entry.activityUpdatedAt === 'number' && Number.isFinite(entry.activityUpdatedAt)) {
        return entry.activityUpdatedAt;
      }
      if (typeof entry.updatedAt === 'number' && Number.isFinite(entry.updatedAt)) {
        return entry.updatedAt;
      }
      return typeof entry.createdAt === 'number' && Number.isFinite(entry.createdAt)
        ? entry.createdAt
        : Date.now();
    };

    const normalizeAndSort = (entries: LiveStreamEntry[]): LiveStreamEntry[] =>
      entries.sort((a, b) => {
        const aActivity = resolveActivityTimestamp(a);
        const bActivity = resolveActivityTimestamp(b);
        if (aActivity !== bActivity) {
          return bActivity - aActivity;
        }
        const aCreated =
          typeof a.createdAt === 'number' && Number.isFinite(a.createdAt)
            ? a.createdAt
            : resolveActivityTimestamp(a);
        const bCreated =
          typeof b.createdAt === 'number' && Number.isFinite(b.createdAt)
            ? b.createdAt
            : resolveActivityTimestamp(b);
        return bCreated - aCreated;
      });

    const getTextLength = (entry: LiveStreamEntry): number => {
      if (entry.media?.kind === 'text' && typeof entry.media.text === 'string') {
        return entry.media.text.length;
      }
      return 0;
    };

    const getEntryMetadata = (entry: LiveStreamEntry): Record<string, unknown> | null => {
      if (entry.media && typeof entry.media === 'object' && 'metadata' in entry.media) {
        const metadata = (entry.media as { metadata?: Record<string, unknown> | null }).metadata;
        return metadata && typeof metadata === 'object'
          ? (metadata as Record<string, unknown>)
          : null;
      }
      return null;
    };

    const coerceDesktopOrdinal = (value: unknown): number | null => {
      if (typeof value === 'number' && Number.isFinite(value)) {
        const normalized = Math.trunc(value);
        return normalized > 0 ? normalized : null;
      }
      if (typeof value === 'string') {
        const trimmed = value.trim();
        if (!trimmed) {
          return null;
        }
        const parsed = Number.parseInt(trimmed, 10);
        if (Number.isFinite(parsed) && parsed > 0) {
          return parsed;
        }
      }
      return null;
    };

    const deriveDesktopKey = (metadata: Record<string, unknown> | null): string | null => {
      if (!metadata) {
        return null;
      }
      const explicit =
        typeof metadata.desktopStreamLabel === 'string' && metadata.desktopStreamLabel.trim()
          ? metadata.desktopStreamLabel.trim().toLowerCase()
          : null;
      if (explicit) {
        return `desktop:${explicit}`;
      }
      const displayIds =
        Array.isArray(metadata.desktopStreamDisplayIds) &&
        metadata.desktopStreamDisplayIds.length > 0
          ? metadata.desktopStreamDisplayIds
          : Array.isArray(metadata.displayIds) && metadata.displayIds.length > 0
            ? metadata.displayIds
            : null;
      const ordinals = (displayIds ?? [])
        .map(coerceDesktopOrdinal)
        .filter((value): value is number => value !== null);
      const primaryOrdinal =
        ordinals[0] ??
        coerceDesktopOrdinal(metadata.displayId) ??
        coerceDesktopOrdinal(metadata.display) ??
        coerceDesktopOrdinal(metadata.screenId);
      if (primaryOrdinal !== null) {
        return `desktop:display:${primaryOrdinal}`;
      }
      return null;
    };

    const deriveAppKey = (metadata: Record<string, unknown> | null): string | null => {
      if (!metadata) {
        return null;
      }
      const appName =
        typeof metadata.appName === 'string' && metadata.appName.trim().length > 0
          ? metadata.appName.trim()
          : null;
      const windowTitle =
        typeof metadata.windowTitle === 'string' && metadata.windowTitle.trim().length > 0
          ? metadata.windowTitle.trim()
          : null;
      const bundleId =
        typeof metadata.bundleId === 'string' && metadata.bundleId.trim().length > 0
          ? metadata.bundleId.trim()
          : typeof metadata.appBundleId === 'string' && metadata.appBundleId.trim().length > 0
            ? metadata.appBundleId.trim()
            : null;
      if (appName || windowTitle || bundleId) {
        const labelParts = [appName, windowTitle].filter(Boolean) as string[];
        const label =
          labelParts.length === 2 && labelParts[0].toLowerCase() !== labelParts[1].toLowerCase()
            ? `${labelParts[0]}: ${labelParts[1]}`
            : (labelParts[0] ?? bundleId);
        if (label) {
          return `app:${label.toLowerCase()}`;
        }
      }
      return null;
    };

    const deriveStreamKey = (entry: LiveStreamEntry): string => {
      const metadata = getEntryMetadata(entry);
      // For terminal streams, use terminalSessionId from metadata as the canonical key
      if (entry.streamType === 'terminal') {
        if (metadata && typeof metadata === 'object') {
          const terminalId =
            typeof metadata.terminalSessionId === 'string' && metadata.terminalSessionId.trim()
              ? metadata.terminalSessionId.trim()
              : null;
          if (terminalId) {
            return `terminal:${terminalId}`;
          }
        }
      }

      if (entry.streamType === 'desktop') {
        const desktopKey = deriveDesktopKey(metadata);
        if (desktopKey) {
          return desktopKey;
        }
      }

      if (entry.streamType === 'app') {
        const appKey =
          deriveAppKey(metadata) ?? (entry.title ? `app:${entry.title.toLowerCase()}` : null);
        if (appKey) {
          return appKey;
        }
      }

      return entry.streamId;
    };

    const shouldPreferIncomingEntry = (
      existing: LiveStreamEntry,
      incoming: LiveStreamEntry
    ): boolean => {
      if (existing.streamType === 'terminal' && incoming.streamType === 'terminal') {
        const existingText = getTextLength(existing);
        const incomingText = getTextLength(incoming);
        if (incomingText > existingText + 50) {
          return true;
        }
        if (existing.status === 'running' && incoming.status !== 'running') {
          return true;
        }
      }

      if (!existing.recording && incoming.recording) {
        return true;
      }
      if (!existing.media && incoming.media) {
        return true;
      }
      if (
        incoming.status !== 'running' &&
        (incoming.updatedAt ?? 0) > (existing.updatedAt ?? 0) + 750 &&
        existing.status === 'running'
      ) {
        return true;
      }

      return false;
    };

    const mergeStreamEntries = (
      existing: LiveStreamEntry,
      incoming: LiveStreamEntry
    ): LiveStreamEntry => {
      const mergedRecording = incoming.recording ?? existing.recording ?? null;

      // For terminals, preserve media with more content
      let mergedMedia = incoming.media?.kind ? incoming.media : existing.media;
      if (existing.streamType === 'terminal' && incoming.streamType === 'terminal') {
        const existingTextLen = getTextLength(existing);
        const incomingTextLen = getTextLength(incoming);
        // Keep the media with more content
        if (existingTextLen > incomingTextLen) {
          mergedMedia = existing.media ?? mergedMedia;
        }
      }

      const mergedHistory =
        Array.isArray(incoming.fileHistory) && incoming.fileHistory.length > 0
          ? incoming.fileHistory
          : existing.fileHistory;

      const merged: LiveStreamEntry = {
        ...existing,
        ...incoming,
        streamId: existing.streamId,
        title: existing.title || incoming.title,
        media: mergedMedia,
        recording: mergedRecording,
        fileHistory: mergedHistory,
      };

      const resolveTimestamp = (entry: LiveStreamEntry | null | undefined): number | null => {
        if (!entry) {
          return null;
        }
        const { activityUpdatedAt, updatedAt } = entry;
        if (typeof activityUpdatedAt === 'number' && Number.isFinite(activityUpdatedAt)) {
          return activityUpdatedAt;
        }
        if (typeof updatedAt === 'number' && Number.isFinite(updatedAt)) {
          return updatedAt;
        }
        return null;
      };

      const latestActivity = Math.max(
        resolveTimestamp(existing) ?? -Infinity,
        resolveTimestamp(incoming) ?? -Infinity
      );
      if (Number.isFinite(latestActivity)) {
        merged.activityUpdatedAt = latestActivity;
      }

      const latestUpdated = Math.max(
        typeof existing.updatedAt === 'number' ? existing.updatedAt : -Infinity,
        typeof incoming.updatedAt === 'number' ? incoming.updatedAt : -Infinity
      );
      if (Number.isFinite(latestUpdated)) {
        merged.updatedAt = latestUpdated;
      }

      const earliestCreated = Math.min(
        typeof existing.createdAt === 'number' ? existing.createdAt : Infinity,
        typeof incoming.createdAt === 'number' ? incoming.createdAt : Infinity
      );
      if (Number.isFinite(earliestCreated)) {
        merged.createdAt = earliestCreated;
      }

      return merged;
    };

    // Use liveStreamMap (which has caching logic) instead of deferredLiveStreamMap directly
    // This ensures streams are preserved when the session stops
    const storeEntries = liveStreamMap ? Object.values(liveStreamMap) : [];
    const snapshotEntries =
      currentSession?.liveStreamSnapshots && currentSession?.id
        ? Object.values(currentSession.liveStreamSnapshots)
            .map(snapshot => snapshotToLiveStreamEntry(snapshot, currentSession.id))
            .filter((entry): entry is LiveStreamEntry => Boolean(entry))
        : [];

    const merged = new Map<string, LiveStreamEntry>();

    // Helper to identify blank recorder-only streams that should be filtered
    const isBlankRecorderStream = (entry: LiveStreamEntry): boolean => {
      return (
        entry.title === 'App Stream' &&
        entry.media?.kind === 'video' &&
        entry.media?.mimeType === 'video/webm' &&
        !entry.thumbnailPath &&
        !entry.media?.metadata?.previewFramePath
      );
    };

    const insertEntry = (entry: LiveStreamEntry) => {
      if (isBlankRecorderStream(entry)) {
        return;
      }
      const key = deriveStreamKey(entry);

      const existing = merged.get(key);
      if (!existing) {
        merged.set(key, entry);
        return;
      }

      if (shouldPreferIncomingEntry(existing, entry)) {
        merged.set(key, mergeStreamEntries(existing, entry));
      }
    };

    storeEntries.forEach(insertEntry);
    snapshotEntries.forEach(insertEntry);

    const finalStreams = merged.size > 0 ? normalizeAndSort(Array.from(merged.values())) : [];

    if (finalStreams.length > 0) {
      return finalStreams;
    }

    // No live streams available

    return [];
  }, [liveStreamMap, currentSession?.liveStreamSnapshots, sessionId, currentSession?.id]);

  useEffect(() => {
    const targetSessionId = sessionId ?? currentSession?.id ?? null;
    if (!targetSessionId || !currentSession?.liveStreamSnapshots) {
      return;
    }
    applySnapshotsToLiveStreamStore(targetSessionId, currentSession.liveStreamSnapshots, {
      assumeFinalized: true,
    });
  }, [
    applySnapshotsToLiveStreamStore,
    sessionId,
    currentSession?.id,
    currentSession?.liveStreamSnapshots,
  ]);

  useEffect(() => {
    if (!recordingPollActive) {
      return;
    }

    const snapshots = currentSession?.liveStreamSnapshots;
    if (!snapshots || Object.keys(snapshots).length === 0) {
      return;
    }

    const entries = Object.values(snapshots)
      .map(snapshot =>
        snapshotToLiveStreamEntry(snapshot, currentSession?.id, { assumeFinalized: true })
      )
      .filter((entry): entry is LiveStreamEntry => Boolean(entry));

    if (entries.length === 0) {
      return;
    }

    const computedMap: SessionLiveStreamMap = entries.reduce((acc, entry) => {
      acc[entry.streamId] = entry;
      return acc;
    }, {} as SessionLiveStreamMap);

    const hasPendingRecording = sessionHasPendingRecordings(computedMap);

    if (!hasPendingRecording) {
      setRecordingPollActive(false);
      if (recordingPollRef.current) {
        clearTimeout(recordingPollRef.current);
        recordingPollRef.current = null;
      }
    }
  }, [recordingPollActive, currentSession?.liveStreamSnapshots]);

  useEffect(() => {
    if (hadLiveStreamsRef.current) {
      return;
    }
    const storeCount = liveStreamMap ? Object.keys(liveStreamMap).length : 0;
    const snapshotCount = currentSession?.liveStreamSnapshots
      ? Object.keys(currentSession.liveStreamSnapshots).length
      : 0;
    if (storeCount > 0 || snapshotCount > 0) {
      hadLiveStreamsRef.current = true;
    }
  }, [liveStreamMap, currentSession?.liveStreamSnapshots]);

  useEffect(() => {
    if (!recordingPollActive) {
      if (recordingPollRef.current) {
        clearTimeout(recordingPollRef.current);
        recordingPollRef.current = null;
      }
      return;
    }

    const targetSessionId =
      sessionIdRef.current ?? sessionId ?? initialSession?.id ?? storeSessionKey ?? null;
    if (!targetSessionId) {
      return;
    }

    let cancelled = false;

    const runPoll = async () => {
      try {
        // Remove force: true to allow built-in deduplication
        await hydrateSession(targetSessionId);
        // Get fresh agentId on each poll instead of capturing it in dependency
        const pollAgentId = currentSession?.agentId ?? agentId ?? resolvedAgent?.id ?? null;
        if (pollAgentId) {
          await hydrateSessionLiveStreams(pollAgentId, targetSessionId);
        }
      } catch (error) {
        console.warn('⚠️ [ChatDialogController] Replay polling hydrate failed:', error);
      }

      if (cancelled) {
        return;
      }
      recordingPollRef.current = setTimeout(runPoll, 5000);
    };

    void runPoll();

    return () => {
      cancelled = true;
      if (recordingPollRef.current) {
        clearTimeout(recordingPollRef.current);
        recordingPollRef.current = null;
      }
    };
  }, [
    // Removed currentSession?.agentId to prevent effect re-runs on store updates
    hydrateSession,
    hydrateSessionLiveStreams,
    initialSession?.id,
    recordingPollActive,
    sessionId,
    storeSessionKey,
  ]);

  useEffect(() => {
    if (!sessionId) {
      return;
    }
    if (!isOpen) {
      delete processedEventCountsRef.current[sessionId];
      delete liveProcessedEventBufferRef.current[sessionId];
    }
  }, [isOpen, sessionId]);

  useEffect(() => {
    const targetSessionId = sessionId ?? currentSession?.id ?? storeSessionKey ?? null;
    const targetAgentId = currentSession?.agentId ?? agentId ?? resolvedAgent?.id ?? null;
    if (!targetSessionId || !targetAgentId) {
      return;
    }

    // Use isSubscribed instead of isTracking to allow re-subscription after session_stop.
    // isTracking returns true if we have stored events (kept for replay), but the SSE
    // connection may have been closed. isSubscribed checks for an active connection.
    if (sessionEventsManager.isSubscribed(targetSessionId)) {
      return;
    }

    let subscribed = true;
    sessionEventsManager
      .subscribeToSession(targetSessionId, targetAgentId)
      .catch(error =>
        console.warn('[ChatDialogController] Failed to subscribe to session events', {
          targetSessionId,
          targetAgentId,
          error,
        })
      )
      .finally(() => {
        if (!subscribed && sessionEventsManager.isTracking(targetSessionId)) {
          sessionEventsManager.unsubscribeFromSession(targetSessionId);
        }
      });

    return () => {
      if (subscribed) {
        subscribed = false;
        if (sessionEventsManager.isTracking(targetSessionId)) {
          sessionEventsManager.unsubscribeFromSession(targetSessionId);
        }
      }
    };
  }, [
    sessionId,
    currentSession?.id,
    currentSession?.agentId,
    agentId,
    resolvedAgent?.id,
    storeSessionKey,
    // Re-run when session becomes active again (e.g., queued message starts processing)
    // This ensures we re-subscribe to SSE after session_stop closed the previous connection
    storeSessionActiveStatus,
  ]);

  // Subscribe to session events from sessionEventsManager
  // This ensures we receive events even when dialog is closed
  useEffect(() => {
    const targetSessionId =
      sessionIdRef.current ?? sessionId ?? initialSession?.id ?? storeSessionKey ?? null;
    if (!targetSessionId) {
      return;
    }

    const processPendingEvents = () => {
      const events = sessionEventsManager.getSessionEvents(targetSessionId) as StreamEvent[];
      if (!events || events.length === 0) {
        return;
      }

      let processedCount = processedEventCountsRef.current[targetSessionId] ?? 0;
      if (processedCount > events.length) {
        processedCount = 0;
      }

      for (let index = processedCount; index < events.length; index += 1) {
        const event = events[index];
        const signature = serializeEvent(event);
        if (signature) {
          const buffer = liveProcessedEventBufferRef.current[targetSessionId];
          if (buffer && buffer.has(signature)) {
            buffer.delete(signature);
            continue;
          }
        }

        try {
          processStreamEvent(event, { sessionId: targetSessionId });
        } catch (error) {
          console.warn(`⚠️ [Dialog] Failed to process event:`, error);
        }
      }

      processedEventCountsRef.current[targetSessionId] = events.length;
    };

    processPendingEvents();

    const unsubscribe = sessionEventsManager.subscribe(eventSessionId => {
      if (eventSessionId !== targetSessionId) {
        return;
      }
      processPendingEvents();
    });

    return () => {
      unsubscribe();
      // Keep processedEventCountsRef to avoid reprocessing old events when dialog reopens
      // The counter will be preserved across dialog open/close cycles so only new events are processed
      // delete processedEventCountsRef.current[targetSessionId];
      delete liveProcessedEventBufferRef.current[targetSessionId];
    };
  }, [sessionId, initialSession?.id, storeSessionKey, processStreamEvent]);

  const handleExamplePhraseClick = useCallback(
    (phrase: string) => {
      const trimmed = phrase.trim();
      if (!trimmed) {
        return;
      }
      setMessage('');
      void handleStream({
        message: ensureAskPrefix(resolvedAgent?.name ?? agentId, trimmed),
      });
    },
    [agentId, handleStream, resolvedAgent?.name]
  );

  const markSessionStoppedLocally = useCallback(
    (targetSessionId: string | null) => {
      if (!targetSessionId) {
        return;
      }

      const streamingStore = useSessionStreamingStore.getState();
      const existingStreams = streamingStore.liveStreams[targetSessionId];
      if (existingStreams) {
        Object.values(existingStreams).forEach(entry => {
          if (!entry) {
            return;
          }
          const nextStatus = entry.status === 'error' ? 'error' : 'ended';
          if (entry.status !== nextStatus) {
            streamingStore.updateLiveStream(targetSessionId, {
              ...entry,
              status: nextStatus,
              updatedAt: Date.now(),
            });
          }
        });
      }
      markSessionEnded(targetSessionId);

      setCurrentSession(prevState =>
        prevState && prevState.id === targetSessionId
          ? {
              ...prevState,
              lastActivity: new Date(),
            }
          : prevState
      );
    },
    [markSessionEnded, setCurrentSession]
  );

  const abortStreaming = useCallback(async () => {
    const targetSessionId = sessionIdRef.current ?? storeSessionKey ?? null;
    if (!targetSessionId) {
      console.warn('⚠️ [abortStreaming] No session ID to stop');
      return;
    }

    const controller = activeStreamControllerRef.current;
    if (controller) {
      try {
        controller.abort();
      } catch (abortError) {
        console.warn('⚠️ [abortStreaming] Failed to abort active stream controller:', abortError);
      }
      activeStreamControllerRef.current = null;
    }

    // Just call backend API - backend will broadcast stop event via SSE
    let shouldPollForReplay = false;
    try {
      if (ENABLE_SESSION_DEBUG_LOGS) {
        sessionDebugLog(`🛑 [abortStreaming] Stopping session: ${targetSessionId}`);
      }
      const agentIdentifier = resolvedAgent?.id ?? agentId ?? null;
      const cancelPath = resolveCancelSessionPath(targetSessionId, agentIdentifier);
      if (!cancelPath) {
        throw new Error('Unable to resolve cancel session endpoint');
      }
      shouldPollForReplay = true;
      await api.call({
        method: 'POST',
        path: cancelPath,
      });
      if (ENABLE_SESSION_DEBUG_LOGS) {
        sessionDebugLog(`✅ [abortStreaming] Stop request sent for session: ${targetSessionId}`);
      }

      // Proactively cancel any remaining live stream providers so clicks/typing stop immediately
      const streams = liveStreamMap ? Object.values(liveStreamMap) : [];
      await Promise.all(
        streams
          .map(stream => {
            if (!stream?.streamId) {
              return null;
            }
            const path = resolveCancelStreamPath(stream.streamId, agentIdentifier);
            if (!path) {
              return null;
            }
            return api
              .call({
                method: 'POST',
                path,
              })
              .catch(error => {
                console.warn(
                  `⚠️ [abortStreaming] Failed to cancel stream ${stream.streamId}:`,
                  error
                );
              });
          })
          .filter(Boolean)
      );
    } catch (error) {
      console.error('❌ [abortStreaming] Failed to stop session:', error);
      shouldPollForReplay = false;
    }

    markSessionStoppedLocally(targetSessionId);
    setIsStreamActive(false);

    // Reset local UI state only
    setLoading(false);
    setStreamingOutput('');
    setRecordingPollActive(shouldPollForReplay);
  }, [
    api,
    resolveCancelSessionPath,
    resolveCancelStreamPath,
    resolvedAgent?.id,
    agentId,
    storeSessionKey,
    markSessionStoppedLocally,
    liveStreamMap,
  ]);

  const hasMessages = (currentSession?.messages?.length ?? 0) > 0;
  const canSend = Boolean(message.trim()) && !effectiveLoading;
  const sessionMessages = currentSession?.messages ?? [];
  const approvalToolName =
    pendingToolApproval?.tool?.name ?? pendingToolApproval?.tool?.resolvedId ?? 'Tool Request';

  const clearErrorBanner = useCallback(() => setErrorBanner(null), []);

  const reconnectSession = useCallback(async () => {
    const targetSessionId = sessionIdRef.current ?? storeSessionKey ?? null;
    if (!targetSessionId) {
      return;
    }
    await hydrateSession(targetSessionId, { force: true });
    setErrorBanner(null);
  }, [hydrateSession, storeSessionKey]);

  return {
    message,
    setMessage,
    loading: effectiveLoading,
    sessionId,
    currentSession,
    agent: resolvedAgent,
    examplePhrases,
    streamingOutput,
    errorBanner,
    pendingToolApproval,
    approvingToolId,
    liveStreams,
    hasMessages,
    canSend,
    sessionMessages,
    approvalToolName,
    handleApproveTool,
    handleRejectTool,
    handleSendMessage,
    handleExamplePhraseClick,
    resetAndClose,
    clearErrorBanner,
    abortStreaming,
    isStreamActive,
    isBackendSessionActive: storeSessionActiveStatus,
    streamPreferences,
    reconnectSession,
    handleQueueMessage,
    queuedMessages,
    queuedPendingCount,
    queueing: queueSubmitting,
  };
}

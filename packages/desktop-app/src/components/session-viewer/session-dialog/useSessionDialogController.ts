import {
  useCallback,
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
  SessionConversation,
  SessionLiveStreamSnapshot,
  SessionMessage,
  SessionPausedAction,
  ToolExecutionRecord,
} from '@aglit-ai/types';
import type { LiveStreamEvent } from '@aglit-ai/types/dist/live-stream-types';
import { SessionStreamType } from '../../../types/sessionStreamTypes';
import type { StreamInteractionDefinition } from '../../../types/streamInteractionTypes';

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
import { resolveSessionAssetSrc } from '../../../utils/sessionAssetUtils';
import { dedupeSessionToolExecutions } from '../../../utils/toolExecutionUtils';

import type { Provider, SessionAgentSummary, SessionDialogProps, StreamPreferences } from './types';

type StreamMedia =
  | {
      kind: 'image';
      src: string;
      mimeType: string;
      label?: string | null;
      metadata?: Record<string, unknown> | null;
    }
  | {
      kind: 'video';
      src: string;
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

const toAgentSummary = (
  input: Agent | AgentConfig | null | undefined
): SessionAgentSummary | null => {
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

const conversationToEvents = (conversation: SessionConversation): SessionEvent[] => {
  const events: SessionEvent[] = [];
  (conversation.messages ?? []).forEach(message => {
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
                  ((payload.toolName as string) === toolName ||
                    (payload.name as string) === toolName)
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
    'sharedPath',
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
        typeof record.sharedPath === 'string' ||
        typeof record.outputPath === 'string'
    ) ?? records[0];

  return {
    media: {
      kind: 'image',
      src: resolvedSrc,
      mimeType: inferMimeTypeFromFormat(formatCandidate, resolvedSrc),
      label: labelCandidate ?? null,
      metadata: (metadataRecord as Record<string, any>) ?? null,
    },
    title: labelCandidate,
  };
};

const coercePersistedLiveStreamEntry = (
  streamId: string,
  payload: unknown
): LiveStreamEntry | null => {
  if (!payload || typeof payload !== 'object') {
    return null;
  }

  const record = payload as Record<string, unknown>;
  const mediaPayload = record.media;
  if (!mediaPayload || typeof mediaPayload !== 'object') {
    return null;
  }

  const streamTypeRaw = typeof record.streamType === 'string' ? record.streamType : 'other';
  const streamType = (streamTypeRaw as SessionStreamType) ?? 'other';
  const status =
    typeof record.status === 'string' && record.status.length > 0
      ? (record.status as 'running' | 'ended' | 'error')
      : 'running';
  const updatedAt =
    typeof record.updatedAt === 'number' && Number.isFinite(record.updatedAt)
      ? record.updatedAt
      : Date.now();
  const title =
    typeof record.title === 'string' && record.title.trim().length > 0
      ? record.title.trim()
      : streamId;
  const toolName =
    typeof record.toolName === 'string' && record.toolName.trim().length > 0
      ? record.toolName.trim()
      : null;

  const mediaRecord = mediaPayload as Record<string, unknown>;
  const kind = typeof mediaRecord.kind === 'string' ? mediaRecord.kind : undefined;

  let media: StreamMedia | null = null;
  let recordingPath: string | undefined;
  if (kind === 'text') {
    const text = typeof mediaRecord.text === 'string' ? mediaRecord.text : '';
    const format =
      mediaRecord.format === 'ansi' || mediaRecord.format === 'markdown'
        ? (mediaRecord.format as 'ansi' | 'markdown')
        : 'plain';
    media = {
      kind: 'text',
      text,
      label: typeof mediaRecord.label === 'string' ? mediaRecord.label : null,
      format,
      metadata: (mediaRecord.metadata as Record<string, unknown> | null) ?? null,
    };
  } else if (kind === 'image' || kind === 'video') {
    const dataUrl = typeof mediaRecord.dataUrl === 'string' ? mediaRecord.dataUrl : undefined;
    const pathCandidate =
      typeof mediaRecord.path === 'string'
        ? mediaRecord.path
        : typeof mediaRecord.src === 'string'
          ? mediaRecord.src
          : undefined;
    const resolvedSrc =
      dataUrl ??
      (pathCandidate ? (resolveSessionAssetSrc([pathCandidate]) ?? pathCandidate) : undefined);
    if (!resolvedSrc) {
      return null;
    }
    const mimeType =
      typeof mediaRecord.mimeType === 'string' && mediaRecord.mimeType
        ? mediaRecord.mimeType
        : inferMimeTypeFromFormat(
            typeof mediaRecord.format === 'string' ? mediaRecord.format : undefined,
            resolvedSrc
          );
    media = {
      kind,
      src: resolvedSrc,
      mimeType,
      label: typeof mediaRecord.label === 'string' ? mediaRecord.label : null,
      metadata: (mediaRecord.metadata as Record<string, unknown> | null) ?? null,
    };
    if (kind === 'video') {
      recordingPath = pathCandidate ?? (resolvedSrc?.startsWith('data:') ? undefined : resolvedSrc);
    }
  }

  if (!media) {
    return null;
  }

  const interaction =
    mediaRecord && typeof record.interaction === 'object'
      ? (record.interaction as StreamInteractionDefinition | null)
      : null;

  return {
    streamId,
    title,
    media,
    streamType,
    status,
    updatedAt,
    interaction,
    recordingPath,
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
      label: snapshot.label ?? null,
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
        label: snapshot.label ?? null,
        format: 'plain',
        metadata: snapshot.metadata ?? null,
      };
    }

    return {
      kind: snapshot.kind,
      src: resolvedSrc,
      mimeType: snapshot.mimeType || (snapshot.kind === 'video' ? 'video/mp4' : 'image/png'),
      label: snapshot.label ?? null,
      metadata: snapshot.metadata ?? null,
    };
  }

  return null;
};

const snapshotToLiveStreamEntry = (snapshot: SessionLiveStreamSnapshot): LiveStreamEntry | null => {
  const media = snapshotMediaToLiveStreamMedia(snapshot.media);
  if (!media) {
    return null;
  }

  const updatedAt =
    typeof snapshot.updatedAt === 'string' && snapshot.updatedAt
      ? new Date(snapshot.updatedAt).getTime()
      : Date.now();

  const mediaMetadata =
    media && typeof media === 'object' && 'metadata' in media
      ? ((media as { metadata?: Record<string, unknown> | null }).metadata ?? null)
      : null;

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

  const normalizedToolName =
    typeof snapshot.toolName === 'string' ? snapshot.toolName.toLowerCase() : '';
  const normalizedStreamId =
    typeof snapshot.streamId === 'string' ? snapshot.streamId.toLowerCase() : '';
  const streamIdSegments = normalizedStreamId.split(':').filter(Boolean);
  const streamIdIndicatesTerminal = streamIdSegments.some(
    segment =>
      segment === 'terminal' || segment.startsWith('terminal_') || segment.startsWith('terminal-')
  );
  const looksTerminal =
    normalizedToolName.includes('terminal') ||
    streamIdIndicatesTerminal ||
    metadataIndicatesTerminal;

  let terminalMetadata: Record<string, unknown> | null = null;
  let hasInteractiveTerminal = false;

  if (looksTerminal) {
    const baseMetadata =
      mediaMetadata && typeof mediaMetadata === 'object'
        ? { ...(mediaMetadata as Record<string, unknown>) }
        : {};

    const explicitTerminalId =
      typeof baseMetadata.terminalSessionId === 'string'
        ? baseMetadata.terminalSessionId.trim()
        : '';

    hasInteractiveTerminal = explicitTerminalId.length > 0;

    let derivedTerminalId = explicitTerminalId;
    if (!derivedTerminalId && typeof snapshot.streamId === 'string') {
      const suffix = snapshot.streamId.split(':').pop() ?? '';
      if (suffix.startsWith('terminal_')) {
        derivedTerminalId = suffix.slice('terminal_'.length);
      } else if (suffix === 'terminal') {
        derivedTerminalId = snapshot.streamId;
      }
    }

    if (derivedTerminalId && !baseMetadata.terminalSessionId) {
      baseMetadata.terminalSessionId = derivedTerminalId;
    }

    if (typeof baseMetadata.streamSubtype !== 'string') {
      baseMetadata.streamSubtype = 'terminal_log';
    }

    baseMetadata.isTerminalStream = true;

    terminalMetadata = Object.keys(baseMetadata).length > 0 ? baseMetadata : null;
  }

  const rawStreamType = (snapshot.streamType ?? 'other') as SessionStreamType;
  let streamType: SessionStreamType =
    rawStreamType === 'browser' ||
    rawStreamType === 'app' ||
    rawStreamType === 'desktop' ||
    rawStreamType === 'terminal'
      ? rawStreamType
      : 'other';

  if (streamType === 'other' && looksTerminal) {
    streamType = 'terminal';
  }

  const terminalTitle = 'Terminal';
  const title =
    looksTerminal || streamType === 'terminal' ? terminalTitle : snapshot.title || 'Live Stream';

  const rawStatus = typeof snapshot.status === 'string' ? snapshot.status : 'ended';
  const normalizedStatus: LiveStreamEntry['status'] =
    rawStatus === 'running'
      ? 'running'
      : rawStatus === 'error'
        ? 'error'
        : rawStatus === 'ended'
          ? 'ended'
          : 'ended';

  const hideTerminalText = hasInteractiveTerminal && normalizedStatus === 'running';

  const normalizedMedia =
    looksTerminal && media.kind === 'text'
      ? {
          ...media,
          label: media.label && media.label.trim().length > 0 ? media.label : terminalTitle,
          format: 'ansi' as const,
          text: hideTerminalText ? '' : typeof media.text === 'string' ? media.text : '',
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
  const placeholderLabel =
    snapshot.title ||
    (streamType === 'browser'
      ? BROWSER_STREAM_DEFAULT_LABEL
      : streamType === 'app' || streamType === 'desktop'
        ? APP_STREAM_DEFAULT_LABEL
        : 'Live Stream');

  let finalMedia: LiveStreamEntry['media'] =
    streamType === 'browser' && normalizedMedia.kind === 'image' && isIncomplete
      ? {
          kind: 'text',
          text: 'Connecting to browser stream…',
          label: placeholderLabel,
          format: 'plain',
          metadata: normalizedMedia.metadata ?? null,
        }
      : (streamType === 'app' || streamType === 'desktop') && normalizedMedia.kind === 'image' && isIncomplete
        ? {
            kind: 'text',
            text: 'Connecting to app stream…',
            label: placeholderLabel,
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
    label: placeholderLabel,
    format: 'plain',
    metadata: {
      ...(finalMedia.metadata ?? null),
      recordingMissing: true,
    },
  };

  let recordingPath: string | undefined;
  if (snapshot.media.kind === 'video') {
    const candidates = [
      typeof snapshot.media.localPath === 'string' ? snapshot.media.localPath.trim() : '',
      typeof snapshot.media.path === 'string' ? snapshot.media.path.trim() : '',
    ].filter(candidate => candidate.length > 0);
    if (candidates.length > 0) {
      [recordingPath] = candidates;
    }
  }

  const metadataRecordingPath =
    mediaMetadata && typeof mediaMetadata === 'object' && mediaMetadata
      ? typeof (mediaMetadata as Record<string, unknown>).recordingPath === 'string'
        ? ((mediaMetadata as Record<string, unknown>).recordingPath as string)
        : typeof (mediaMetadata as Record<string, unknown>).hostRecordingPath === 'string'
          ? ((mediaMetadata as Record<string, unknown>).hostRecordingPath as string)
          : null
      : null;

  if (!recordingPath && metadataRecordingPath && metadataRecordingPath.trim().length > 0) {
    recordingPath = metadataRecordingPath.trim();
  }

  if (
    recordingPath &&
    (streamType === 'browser' || streamType === 'app' || streamType === 'desktop') &&
    finalMedia.kind !== 'video'
  ) {
    const resolvedRecordingSrc = resolveSessionAssetSrc([recordingPath]) ?? recordingPath;
    const currentMetadata =
      finalMedia && typeof finalMedia === 'object' && 'metadata' in finalMedia
        ? ((finalMedia as { metadata?: Record<string, unknown> | null }).metadata ?? null)
        : null;
    const mergedMetadata = currentMetadata ? { ...currentMetadata } : {};
    mergedMetadata.recordingPath = resolvedRecordingSrc;
    finalMedia = {
      kind: 'video',
      src: resolvedRecordingSrc,
      mimeType: inferVideoMimeType(recordingPath),
      label: finalMedia.label ?? placeholderLabel,
      metadata: Object.keys(mergedMetadata).length > 0 ? mergedMetadata : null,
    };
    recordingPath = resolvedRecordingSrc;
  }

  const isReplayableStream =
    streamType === 'browser' || streamType === 'app' || streamType === 'desktop';
  const replayMissing =
    isReplayableStream && isComplete && finalMedia.kind !== 'video' && finalMedia.kind !== 'text';

  return {
    streamId: snapshot.streamId,
    title,
    media: replayMissing ? errorMedia : finalMedia,
    streamType,
    updatedAt,
    status: replayMissing && normalizedStatus === 'ended' ? 'error' : normalizedStatus,
    recordingPath,
  };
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

const BROWSER_STREAM_DEFAULT_LABEL = 'Browser';
const BROWSER_CONSOLE_STREAM_DEFAULT_LABEL = 'Browser Console';
const APP_STREAM_DEFAULT_LABEL = 'App Window';
const GENERIC_STREAM_LABELS = new Set(
  [
    APP_STREAM_DEFAULT_LABEL,
    'App Stream',
    'App Capture',
    'Desktop Stream',
    'Desktop Capture',
    'Application',
  ].map(label => label.toLowerCase())
);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const coerceLabel = (value: unknown): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
};

const isMeaningfulLabel = (label: string | null | undefined): label is string => {
  if (!label) {
    return false;
  }
  const trimmed = label.trim();
  if (!trimmed) {
    return false;
  }
  const lower = trimmed.toLowerCase();
  if (GENERIC_STREAM_LABELS.has(lower)) {
    return false;
  }
  return !lower.startsWith('1p_') && !lower.startsWith('first-party');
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

const normalizeStreamLabel = (
  preferred: string | null | undefined,
  eventData: Record<string, unknown>,
  existing?: LiveStreamEntry
): string => {
  const metadata = isRecord(eventData.metadata) ? eventData.metadata : null;

  const existingLabel =
    (existing && typeof existing.media === 'object' && existing.media
      ? coerceLabel((existing.media as { label?: unknown }).label)
      : null) ?? coerceLabel(existing?.title);

  const candidates = [
    coerceLabel(preferred),
    coerceLabel(eventData.label),
    metadata ? coerceLabel(metadata.label) : null,
    metadata ? coerceLabel(metadata.streamLabel) : null,
    coerceLabel(eventData.windowTitle),
    metadata ? coerceLabel(metadata.windowTitle) : null,
    coerceLabel(eventData.appName),
    metadata ? coerceLabel(metadata.appName) : null,
    existingLabel,
    humanizeToolIdentifier(eventData.toolName),
  ];

  for (const candidate of candidates) {
    if (isMeaningfulLabel(candidate)) {
      return candidate.trim();
    }
  }

  for (const candidate of candidates) {
    if (candidate) {
      return candidate.trim();
    }
  }

  return APP_STREAM_DEFAULT_LABEL;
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
const getBrowserStreamId = (sessionId: string) => buildStreamId(sessionId, 'browser');
const getBrowserConsoleStreamId = (sessionId: string) =>
  buildStreamId(sessionId, 'browser_console');
const getDesktopStreamId = (sessionId: string) => buildStreamId(sessionId, 'app');
const getTerminalStreamId = (sessionId: string) => buildStreamId(sessionId, 'terminal');
const getAnnotationStreamId = (sessionId: string, annotationId: string) =>
  buildStreamId(sessionId, `annotation_${sanitizeStreamKey(annotationId)}`);
const sanitizeStreamKey = (value: string): string =>
  value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'stream';

const sanitizeStreamComponent = (value: string): string => value.replace(/[^a-zA-Z0-9_-]+/g, '_');

const deriveDesktopStreamIdFromData = (
  sessionId: string,
  data: Record<string, unknown>
): string => {
  const metadata =
    data.metadata && typeof data.metadata === 'object'
      ? (data.metadata as Record<string, unknown>)
      : null;

  // Check for display number first - desktop streams should be keyed by display
  const displayNumber =
    metadata?.display ||
    metadata?.displayId ||
    metadata?.screenId ||
    data.display ||
    data.displayId ||
    data.screenId;
  const hasDisplayNumber = typeof displayNumber === 'number' || typeof displayNumber === 'string';

  if (hasDisplayNumber) {
    // Desktop/screen recording streams use display number
    return `${sessionId}:desktop:display${displayNumber}`;
  }

  // Otherwise use bundleId for app-specific streams
  const rawBundle =
    (metadata &&
      typeof metadata.desktopAppleBundleId === 'string' &&
      metadata.desktopAppleBundleId) ||
    (typeof data.appBundleId === 'string' && data.appBundleId) ||
    (typeof data.bundleId === 'string' && data.bundleId) ||
    'desktop';
  const sanitizedBundle = sanitizeStreamComponent(String(rawBundle));
  const windowIdValue =
    metadata && metadata.windowId !== undefined
      ? metadata.windowId
      : data.windowId !== undefined
        ? data.windowId
        : null;
  const windowSuffix =
    windowIdValue !== null && windowIdValue !== undefined && String(windowIdValue).length > 0
      ? `_window_${sanitizeStreamComponent(String(windowIdValue))}`
      : '';
  return buildStreamId(sessionId, `app_${sanitizedBundle}${windowSuffix}`);
};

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

    const unsubscribe = useSessionStreamingStore.subscribe(state => {
      const next = state.liveStreams[sessionId] ?? null;
      setLiveStreamMap(next);
    });

    return unsubscribe;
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
    src: media.src,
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
  let metadata = rawMetadata && typeof rawMetadata === 'object' ? { ...rawMetadata } : undefined;
  const resolvedImageMedia = resolveImageMediaFromMetadata(metadata ?? null, result);
  const screenshotMetadataRecord =
    resolvedImageMedia &&
    (resolvedImageMedia.media.kind === 'image' || resolvedImageMedia.media.kind === 'video')
      ? (resolvedImageMedia.media.metadata as Record<string, unknown> | undefined)
      : undefined;
  const derivedScreenshotPath =
    (screenshotMetadataRecord && typeof screenshotMetadataRecord.sessionAssetUri === 'string'
      ? (screenshotMetadataRecord.sessionAssetUri as string)
      : undefined) ??
    (screenshotMetadataRecord && typeof screenshotMetadataRecord.sharedPath === 'string'
      ? (screenshotMetadataRecord.sharedPath as string)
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

  if (terminalSessionIdCandidate) {
    if (!metadata) {
      metadata = {};
    }
    if (typeof metadata.terminalSessionId !== 'string') {
      metadata.terminalSessionId = terminalSessionIdCandidate;
    }
    if (
      typeof metadata.terminalStreamId !== 'string' ||
      !(metadata.terminalStreamId as string).trim()
    ) {
      metadata.terminalStreamId = sanitizeStreamKey(terminalSessionIdCandidate);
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

  const baseTerminalStreamId = getTerminalStreamId(sessionId);
  let streamId =
    resolvedStreamId ?? (canStream ? baseTerminalStreamId : buildToolStreamId(sessionId, payload));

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
          const imageEntry: LiveStreamEntry = {
            streamId,
            title: streamTitle,
            media: imageMedia.media,
            streamType: 'app',
            updatedAt: Date.now(),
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
        // Use the specific streamId (which includes display number or bundleId)
        // instead of generic getDesktopStreamId to avoid overwriting different streams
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
          setTimeout(() => {
            updateLiveStream(sessionId, {
              ...existingDesktop,
              streamId,
              media: nextMedia,
              updatedAt: Date.now(),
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

  const fallbackTerminalSessionId =
    (typeof metaTerminal?.sessionId === 'string' && metaTerminal.sessionId.trim().length > 0
      ? metaTerminal.sessionId.trim()
      : null) ||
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

  const hasInteractiveTerminalSession = canStream && !!resolvedTerminalSessionId;

  const streamTitle =
    (typeof toolName === 'string' && toolName.trim().length > 0 ? toolName.trim() : null) ||
    existing?.title ||
    (hasInteractiveTerminalSession ? TERMINAL_STREAM_DEFAULT_LABEL : 'Live Stream');

  if (hasInteractiveTerminalSession) {
    const interactiveStreamId = `${sessionId}:terminal_${sanitizeStreamKey(resolvedTerminalSessionId)}`;
    if (streamId !== interactiveStreamId) {
      streamId = interactiveStreamId;
      existing = storeState.liveStreams[sessionId]?.[streamId];
    }

    // Don't clear other terminal streams - allow multiple terminals to be visible
    // Each terminal should appear as a separate card in the LiveStreamDock
    // Removed clearLiveStream call to fix issue where first terminal disappears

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
        existingTerminalStreamId ?? sanitizeStreamKey(resolvedTerminalSessionId);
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

    if (!metadata) {
      metadata = {};
    }
    metadata.terminalSessionId = resolvedTerminalSessionId;
    metadata.terminalStreamId = interactiveMetadata.terminalStreamId;
    metadata.isTerminalStream = true;
    metadata.streamSubtype =
      typeof metadata.streamSubtype === 'string' ? metadata.streamSubtype : 'terminal_log';

    payload.metadata = metadata as Record<string, unknown>;

    const existingTextContent = '';
    const entry: LiveStreamEntry = {
      streamId,
      title: streamTitle,
      media: {
        kind: 'text',
        text: existingTextContent ? existingTextContent : '',
        label: streamTitle,
        format: 'ansi',
        metadata: Object.keys(interactiveMetadata).length > 0 ? interactiveMetadata : null,
      },
      streamType: 'terminal',
      updatedAt: Date.now(),
      status: 'running',
      interaction: {
        actions: ['type'],
        target: 'terminal',
        requiresFocus: true,
      },
    };

    updateLiveStream(sessionId, entry);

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
      mediaMetadata.terminalStreamId = sanitizeStreamKey(resolvedTerminalSessionId);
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
      'sharedPath',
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
    updatedAt: Date.now(),
    status:
      phase === 'start'
        ? 'running'
        : phase === 'complete'
          ? 'ended'
          : 'error',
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

const parseBrowserStreamFrame = (payload: unknown) => {
  const source =
    (payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : null) ?? null;

  const rawMetadata =
    source && typeof source.metadata === 'object'
      ? (source.metadata as Record<string, unknown>)
      : null;

  const rawFrame =
    source && typeof source.frame === 'string'
      ? (source.frame as string)
      : source && typeof source.data === 'string'
        ? (source.data as string)
        : null;
  if (!rawFrame) return null;

  const format =
    source && typeof source.format === 'string' && source.format.trim().length > 0
      ? source.format.trim().toLowerCase()
      : 'jpeg';
  const isVideo = format.startsWith('video');
  const mimeType = isVideo
    ? format
    : format === 'png'
      ? 'image/png'
      : format === 'jpg' || format === 'jpeg'
        ? 'image/jpeg'
        : `image/${format}`;
  const src = `data:${mimeType};base64,${rawFrame}`;
  const label = source && typeof source.toolName === 'string' ? (source.toolName as string) : null;

  const metadata =
    rawMetadata !== null
      ? {
          ...rawMetadata,
        }
      : {};

  const focusCandidate =
    (source && typeof (source as Record<string, unknown>).focus === 'boolean'
      ? (source as Record<string, unknown>).focus
      : typeof (source as Record<string, unknown>).focus === 'string'
        ? ((source as Record<string, unknown>).focus as string).toLowerCase() === 'true'
        : null) ??
    (metadata && typeof metadata.focus === 'string'
      ? (metadata.focus as string).toLowerCase() === 'true'
      : metadata && typeof metadata.focus === 'boolean'
        ? (metadata.focus as boolean)
        : null);

  if (focusCandidate === true) {
    metadata.focus = true;
  }

  if (label) {
    metadata.label = label;
  }

  return {
    kind: isVideo ? 'video' : 'image',
    src,
    mimeType,
    label,
    updatedAt: Date.now(),
    metadata,
  } as StreamMedia & { updatedAt: number };
};

const parseDesktopStreamFrame = (payload: unknown) => {
  const source =
    (payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : null) ?? null;

  const rawMetadata =
    source && typeof source.metadata === 'object'
      ? (source.metadata as Record<string, unknown>)
      : null;

  const rawFrame =
    source && typeof source.frame === 'string'
      ? (source.frame as string)
      : source && typeof source.data === 'string'
        ? (source.data as string)
        : null;
  if (!rawFrame) return null;

  const format =
    source && typeof source.format === 'string' && source.format.trim().length > 0
      ? source.format.trim().toLowerCase()
      : 'jpeg';
  const isVideo = format.startsWith('video');
  const mimeType = isVideo
    ? format
    : format === 'png'
      ? 'image/png'
      : format === 'jpg' || format === 'jpeg'
        ? 'image/jpeg'
        : `image/${format}`;
  const src = `data:${mimeType};base64,${rawFrame}`;

  // Extract label from various fields (desktop streams send label/toolName, app streams send appName/windowName)
  const explicitLabel = source && typeof source.label === 'string' ? source.label : null;
  const toolName = source && typeof source.toolName === 'string' ? source.toolName : null;
  const appName = source && typeof source.appName === 'string' ? source.appName : null;
  const windowName = source && typeof source.windowName === 'string' ? source.windowName : null;
  const label = explicitLabel || toolName || appName || windowName || APP_STREAM_DEFAULT_LABEL;

  const metadata =
    rawMetadata !== null
      ? {
          ...rawMetadata,
        }
      : {};

  if (typeof (source as Record<string, unknown>)?.bundleId === 'string') {
    metadata.bundleId = (source as Record<string, unknown>)?.bundleId;
  }
  if (appName) {
    metadata.appName = appName;
  }
  if (windowName) {
    metadata.windowName = windowName;
  }
  metadata.label = label;

  return {
    kind: isVideo ? 'video' : 'image',
    src,
    mimeType,
    label,
    updatedAt: Date.now(),
    metadata,
  } as StreamMedia & { updatedAt: number };
};

type ControllerConfig = Omit<SessionDialogProps, 'messagePlaceholder' | 'allowSessionActions'>;

export type SessionDialogController = {
  message: string;
  setMessage: Dispatch<SetStateAction<string>>;
  loading: boolean;
  sessionId: string | null;
  currentSession: SessionConversation | null;
  agent: SessionAgentSummary | null;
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
  handleSendMessage: () => Promise<void>;
  handleExamplePhraseClick: (phrase: string) => void;
  resetAndClose: () => void;
  clearErrorBanner: () => void;
  abortStreaming: () => Promise<void>;
  streamPreferences: StreamPreferences;
  reconnectSession: () => Promise<void>;
};

export function useSessionDialogController({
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
}: ControllerConfig): SessionDialogController {
  // For autoLaunch, don't prefill the input (user doesn't need to see it)
  // For manual launches, prefill by default
  const [message, setMessage] = useState(() => (autoLaunch ? '' : (initialMessage ?? '')));
  const [loading, setLoading] = useState(false);
  const [sessionId, setSessionId] = useState<string | null>(
    initialSession?.id ?? forkSessionId ?? null
  );
  const sessionIdRef = useRef<string | null>(sessionId);
  const [currentSession, setCurrentSession] = useState<SessionConversation | null>(null);

  const normalizedSessionContext = useMemo(() => {
    if (typeof sessionContext !== 'string') {
      return null;
    }
    const trimmed = sessionContext.trim();
    return trimmed.length > 0 ? trimmed : null;
  }, [sessionContext]);

  // Track locked streams to prevent status regression
  const streamStatusLocksRef = useRef<Set<string>>(new Set());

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

  const initialMessageRef = useRef(initialMessage || '');
  const autoLaunchTriggeredRef = useRef(false);
  const previousIsOpenRef = useRef(false);
  const hydratedSessionsRef = useRef<Set<string>>(new Set());
  const activeStreamIdRef = useRef<string | null>(null);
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
  const sessionSnapshots = useSessionStreamingStore(state => state.sessionSnapshots);
  const setSessionSnapshot = useSessionStreamingStore(state => state.setSessionSnapshot);
  const updateSessionSnapshot = useSessionStreamingStore(state => state.updateSessionSnapshot);
  const markActive = useSessionStreamingStore(state => state.markActive);
  const markComplete = useSessionStreamingStore(state => state.markComplete);
  const loadRecentConversations = useSessionHistoryStore(state => state.loadRecentConversations);

  const initialSessionId = initialSession?.id ?? null;
  const storeSessionKey = sessionId ?? initialSessionId ?? forkSessionId ?? null;
  const storeActiveSession = storeSessionKey ? activeSessionsMap[storeSessionKey] : undefined;

  const updateStreamingOutput = useCallback((updater: (prev: string) => string) => {
    setStreamingOutput(prev => updater(prev));
  }, []);

  const isStoreStreaming = useMemo(() => {
    if (!storeActiveSession) {
      return false;
    }
    if (storeActiveSession.status === 'ended') {
      return false;
    }
    if (storeActiveSession.hasPendingApproval) {
      return false;
    }
    if (storeActiveSession.isStreaming) {
      return true;
    }
    if (storeActiveSession.streamId) {
      return true;
    }
    if (
      typeof storeActiveSession.streamingOutput === 'string' &&
      storeActiveSession.streamingOutput.length > 0
    ) {
      return true;
    }
    return false;
  }, [
    storeActiveSession?.status,
    storeActiveSession?.hasPendingApproval,
    storeActiveSession?.isStreaming,
    storeActiveSession?.streamId,
    storeActiveSession?.streamingOutput,
  ]);

  const effectiveLoading = loading || isStoreStreaming;
  useEffect(() => {
    const targetSessionId = sessionIdRef.current ?? storeSessionKey ?? null;
    if (!targetSessionId) {
      return;
    }
    const snapshot = sessionSnapshots[targetSessionId];
    if (!snapshot) {
      return;
    }
    const snapshotVersion = snapshot.lastUpdated ?? 0;
    if (snapshotVersion && appliedSnapshotVersionRef.current === snapshotVersion) {
      return;
    }
    const nextConversation = snapshot.conversation ?? null;
    const nextStreamingOutput =
      typeof snapshot.streamingOutput === 'string' ? snapshot.streamingOutput : '';
    const nextPendingApproval = snapshot.pendingToolApproval ?? null;

    // Always update when snapshot version changes, regardless of current session state
    // This ensures conversation loads correctly when reopening sessions
    if (nextConversation) {
      setCurrentSession(nextConversation);
    }

    if (typeof snapshot.streamingOutput === 'string') {
      setStreamingOutput(nextStreamingOutput);
    }

    if (nextPendingApproval) {
      setPendingToolApproval(nextPendingApproval);
    }

    appliedSnapshotVersionRef.current = snapshotVersion || Date.now();
  }, [sessionSnapshots, storeSessionKey]);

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

  const agents = useAgentStore(state => state.agents);
  const hydrationRetryAttemptsRef = useRef<Record<string, number>>({});
  const appliedSnapshotSessionsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    sessionIdRef.current = sessionId;
    appliedSnapshotVersionRef.current = null;
  }, [sessionId]);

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
        console.debug('[SessionDialog] Conversation rebuild duration', {
          sessionId: targetSessionId,
          eventsCount: events.length,
          durationMs: Math.round(duration),
        });
      }
    },
    [pendingToolApproval, sessionSnapshots, setCurrentSession, setSessionSnapshot, streamingOutput]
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
            console.warn('⚠️ [SessionDialog] Failed to queue conversation rebuild', error);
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
    //   console.warn('[SessionDialog] High event latency detected', {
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
          remaining.push(message);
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
    },
    [appendPendingMessages, rebuildConversationFromEvents]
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
    async (targetAgentId: string, targetSessionId: string, options: { force?: boolean } = {}) => {
      if (!targetAgentId || !targetSessionId) {
        return;
      }

      const forceRefresh = options.force === true;

      if (forceRefresh) {
        appliedSnapshotSessionsRef.current.delete(targetSessionId);
      }

      if (!forceRefresh && appliedSnapshotSessionsRef.current.has(targetSessionId)) {
        return;
      }

      try {
        const encodedAgent = encodeURIComponent(targetAgentId);
        const encodedSession = encodeURIComponent(targetSessionId);
        const response = await api.call<{
          success: boolean;
          streams?: Record<string, unknown>;
        }>({
          method: 'GET',
          path: `/session-live-streams/${encodedAgent}/${encodedSession}`,
        });

        if (!response?.success || !response.streams) {
          return;
        }

        const storeState = useSessionStreamingStore.getState();
        const existingStreams = storeState.liveStreams[targetSessionId] ?? {};

        const entriesDiffer = (a: LiveStreamEntry | undefined, b: LiveStreamEntry): boolean => {
          if (!a) {
            return true;
          }
          if (a.updatedAt !== b.updatedAt || a.status !== b.status) {
            return true;
          }
          if (a.recordingPath !== b.recordingPath) {
            return true;
          }
          if (a.media?.kind !== b.media?.kind) {
            return true;
          }
          if (a.media?.kind === 'text' && b.media?.kind === 'text') {
            if ((a.media.text ?? '') !== (b.media.text ?? '')) {
              return true;
            }
          }
          if (a.media?.kind === 'video' && b.media?.kind === 'video') {
            if ((a.media.src ?? '') !== (b.media.src ?? '')) {
              return true;
            }
          }
          return false;
        };

        Object.entries(response.streams).forEach(([streamId, payload]) => {
          const entry = coercePersistedLiveStreamEntry(streamId, payload);
          if (!entry) {
            return;
          }

          // Check if this stream is locked (status locked at 'ended' or 'error')
          const streamKey = `${targetSessionId}:${streamId}`;
          const isLocked = streamStatusLocksRef.current.has(streamKey);
          const existing = existingStreams[streamId];

          // If stream is locked and trying to change from ended/error to running, prevent it
          if (isLocked && existing) {
            const lockedAtEndState = existing.status === 'ended' || existing.status === 'error';
            const tryingToResurrect = entry.status === 'running';
            if (lockedAtEndState && tryingToResurrect) {
              // Keep the locked status
              return;
            }
          }

          if (entriesDiffer(existing, entry)) {
            updateLiveStream(targetSessionId, entry);
          }
        });

        if (response.streams && Object.keys(response.streams).length > 0) {
          appliedSnapshotSessionsRef.current.add(targetSessionId);
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (!message.includes('404')) {
          console.warn('⚠️ Failed to hydrate live stream snapshots:', error);
        }
      }
    },
    [updateLiveStream]
  );

  const hydrateSession = useCallback(
    async (targetSessionId: string, { force }: { force?: boolean } = {}) => {
      if (!targetSessionId) {
        return;
      }
      if (!force && hydratedSessionsRef.current.has(targetSessionId)) {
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
        console.warn('⚠️ Failed to hydrate session history:', error);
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

        entries.push({
          streamId,
          title: imageMedia.title || execution.toolName || 'App Capture',
          media: storedMedia,
          streamType: 'app',
          updatedAt: coerceTimestamp(execution.timestamp),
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
        const streamId = getTerminalStreamId(sourceSessionId);
        const storeState = useSessionStreamingStore.getState();
        const terminalStream = storeState.liveStreams[sourceSessionId]?.[streamId];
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

  // Hydrate live streams independently for forked sessions
  // This ensures live streams are loaded even if the session conversation doesn't exist yet
  useEffect(() => {
    if (!isOpen || !forkSessionId || !agentId) {
      return;
    }
    void hydrateSessionLiveStreams(agentId, forkSessionId, { force: false });
  }, [isOpen, forkSessionId, agentId, hydrateSessionLiveStreams]);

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
    if (!agentId) {
      return null;
    }
    const fromStore =
      agents.find(entry => entry.id === agentId) ??
      agents.find(entry => {
        const candidateSlug = (entry as { slug?: string }).slug;
        return typeof candidateSlug === 'string' && candidateSlug === agentId;
      });
    return fromStore ?? null;
  }, [agentConfigOverride, agents, agentId]);

  const resolvedAgent = useMemo<SessionAgentSummary | null>(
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

  const normalizedExamplePhrases = useMemo<ExamplePhraseWithTags[]>(
    () => normalizeExamplePhraseList(resolvedAgent?.examplePhrases as any),
    [resolvedAgent?.examplePhrases]
  );

  const filteredExamplePhrases = useMemo<ExamplePhraseWithTags[]>(
    () => filterExamplePhrasesByTags(normalizedExamplePhrases, examplePhraseTagFilter),
    [normalizedExamplePhrases, examplePhraseTagFilter]
  );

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
            '⚠️ [SessionDialogController] Approval timeout - no paused_action_resolved event received'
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
    [agentId, info, pendingToolApproval, resolveRejectToolPath, showError, storeSessionKey]
  );

  const processStreamEvent = useCallback(
    (event: StreamEvent, context: { sessionId: string; markAsActive?: boolean }) => {
      const trackedSessionId = context.sessionId;
      if (!trackedSessionId) {
        return;
      }

      recordServerTiming(event, trackedSessionId);

      // Handle message stream end - model finished generating
      if (event.type === 'message_stream_end') {
        console.log(
          '✅ [SessionDialogController] Message stream ended - model finished generating'
        );
        setLoading(false);
        return;
      }

      // Handle complete event
      if (event.type === 'complete') {
        console.log('✅ [SessionDialogController] Session completed');
        setLoading(false);
        // Backend manages completion status via SSE
        return;
      }

      if (event.type === 'terminal_stream_enable') {
        const eventData = asRecord(event.data) ?? asRecord(event) ?? {};
        const streamIdRaw =
          typeof eventData?.streamId === 'string' && eventData.streamId.trim().length > 0
            ? eventData.streamId.trim()
            : getTerminalStreamId(trackedSessionId);
        const metadataRecord = asRecord(eventData?.metadata) ?? {};
        const terminalSessionId =
          extractStreamSessionId(
            {
              ...eventData,
              metadata: metadataRecord,
            },
            typeof eventData?.terminalSessionId === 'string'
              ? eventData.terminalSessionId
              : typeof metadataRecord.terminalSessionId === 'string'
                ? (metadataRecord.terminalSessionId as string)
                : null
          ) ?? '';
        if (terminalSessionId) {
          eventData.terminalSessionId = terminalSessionId;
        }
        const label =
          typeof eventData?.toolName === 'string' && eventData.toolName.trim().length > 0
            ? eventData.toolName.trim()
            : TERMINAL_STREAM_DEFAULT_LABEL;
        if (terminalSessionId && typeof metadataRecord.terminalSessionId !== 'string') {
          metadataRecord.terminalSessionId = terminalSessionId;
        }
        if (
          terminalSessionId &&
          (typeof metadataRecord.terminalStreamId !== 'string' ||
            !(metadataRecord.terminalStreamId as string).trim())
        ) {
          metadataRecord.terminalStreamId = sanitizeStreamKey(terminalSessionId);
        }
        if (typeof metadataRecord.streamSubtype !== 'string') {
          metadataRecord.streamSubtype = 'terminal_log';
        }
        metadataRecord.isTerminalStream = true;
        eventData.metadata = metadataRecord;

        const existingBacklog = '';
        updateLiveStream(trackedSessionId, {
          streamId: streamIdRaw,
          title: label,
          media: {
            kind: 'text',
            text: existingBacklog || '',
            label,
            format: 'ansi',
            metadata: Object.keys(metadataRecord).length > 0 ? metadataRecord : null,
          },
          streamType: 'terminal',
          updatedAt: Date.now(),
          status: existingBacklog.length > 0 ? 'ended' : 'running',
          interaction: {
            actions: ['type'],
            target: 'terminal',
            requiresFocus: true,
          },
        });
        return;
      }

      if (event.type === 'terminal_stream_disable') {
        const eventData = asRecord(event.data) ?? asRecord(event) ?? {};
        const streamIdRaw =
          typeof eventData?.streamId === 'string' && eventData.streamId.trim().length > 0
            ? eventData.streamId.trim()
            : getTerminalStreamId(trackedSessionId);
        const reason =
          typeof eventData?.reason === 'string' && eventData.reason.trim().length > 0
            ? eventData.reason.trim()
            : 'exited';
        const storeState = useSessionStreamingStore.getState();
        const existing = storeState.liveStreams[trackedSessionId]?.[streamIdRaw];
        if (existing) {
          const exitMessage =
            reason === 'error' ? 'Terminal stream encountered an error.' : 'Terminal exited.';
          const existingMetadata =
            existing.media && existing.media.kind === 'text' && existing.media.metadata
              ? { ...(existing.media.metadata as Record<string, unknown>) }
              : {};
          existingMetadata.statusMessage = exitMessage;
          existingMetadata.reason = reason;
          existingMetadata.streamSubtype = existingMetadata.streamSubtype ?? 'terminal_log';
          existingMetadata.isTerminalStream = true;

          const existingText =
            existing.media && existing.media.kind === 'text' ? (existing.media.text ?? '') : '';
          const nextText = [existingText.trimEnd(), exitMessage]
            .filter(Boolean)
            .join(existingText ? '\n' : '');

          // Lock this stream to prevent status regression
          const streamKey = `${trackedSessionId}:${streamIdRaw}`;
          streamStatusLocksRef.current.add(streamKey);

          updateLiveStream(trackedSessionId, {
            ...existing,
            streamId: streamIdRaw,
            status: reason === 'error' ? 'error' : 'ended',
            updatedAt: Date.now(),
            media: {
              kind: 'text',
              text: nextText,
              label:
                existing.media.kind === 'text' ? (existing.media.label ?? null) : existing.title,
              format: 'ansi',
              metadata: existingMetadata,
            },
            interaction: null,
          });
        }
        // Removed hydration call to break circular loop
        // The stream state is already updated above, no need to re-fetch
        return;
      }

      if (event.type === 'live_stream_update') {
        if (!event || typeof event !== 'object' || !('stream' in event)) {
          return;
        }
        const liveUpdate = event as unknown as LiveStreamEvent;
        const targetSessionId =
          typeof liveUpdate.sessionId === 'string' && liveUpdate.sessionId.trim().length > 0
            ? liveUpdate.sessionId.trim()
            : trackedSessionId;
        if (!targetSessionId || targetSessionId !== trackedSessionId) {
          return;
        }

        const streamUpdate = liveUpdate.stream;
        if (!streamUpdate || typeof streamUpdate.streamId !== 'string') {
          return;
        }

        const existingEntry =
          useSessionStreamingStore.getState().liveStreams[trackedSessionId]?.[
            streamUpdate.streamId
          ] ?? null;

        const mediaSnapshot = liveUpdate.media ?? null;
        const normalizedMedia = mediaSnapshot
          ? snapshotMediaToLiveStreamMedia(mediaSnapshot)
          : existingEntry?.media ?? null;
        if (!normalizedMedia) {
          return;
        }

        const entry: LiveStreamEntry = {
          streamId: streamUpdate.streamId,
          title:
            (typeof streamUpdate.title === 'string' && streamUpdate.title.trim().length > 0
              ? streamUpdate.title.trim()
              : existingEntry?.title) ?? 'Live Stream',
          media: normalizedMedia,
          streamType:
            streamUpdate.streamType && streamUpdate.streamType.length > 0
              ? streamUpdate.streamType
              : existingEntry?.streamType ?? 'other',
          updatedAt: streamUpdate.updatedAt ?? existingEntry?.updatedAt ?? Date.now(),
          status: streamUpdate.status ?? existingEntry?.status ?? 'running',
          interaction: streamUpdate.interaction ?? existingEntry?.interaction ?? null,
          recordingPath:
            streamUpdate.recordingPath ?? existingEntry?.recordingPath ?? undefined,
        };

        updateLiveStream(trackedSessionId, entry);
        return;
      }

      if (event.type === 'browser_stream_begin') {
        const streamId = getBrowserStreamId(trackedSessionId);
        const eventData = asRecord(event.data) ?? asRecord(event) ?? {};
        const focusRequested =
          eventData?.focus === true ||
          eventData?.focus === 'true' ||
          (eventData?.metadata &&
            typeof eventData.metadata === 'object' &&
            ((eventData.metadata as Record<string, unknown>).focus === true ||
              (eventData.metadata as Record<string, unknown>).focus === 'true'));
        const existing =
          useSessionStreamingStore.getState().liveStreams[trackedSessionId]?.[streamId];
        updateLiveStream(trackedSessionId, {
          streamId,
          title: BROWSER_STREAM_DEFAULT_LABEL,
          media: existing?.media ?? {
            kind: 'text',
            text: '',
            label: BROWSER_STREAM_DEFAULT_LABEL,
            format: 'plain',
            metadata: focusRequested ? { focus: true } : undefined,
          },
          streamType: 'browser',
          updatedAt: Date.now(),
          status: existing?.status === 'running' ? 'running' : 'ended',
          interaction: {
            actions: ['click', 'scroll', 'type'],
            target: 'browser',
            requiresFocus: true,
            metadata: focusRequested ? { focus: true } : undefined,
          },
        });
        return;
      }

      if (event.type === 'browser_stream_frame') {
        const eventData = (event.data || event) as Record<string, unknown>;
        const streamId =
          typeof eventData.streamId === 'string' && eventData.streamId.trim().length > 0
            ? eventData.streamId.trim()
            : getBrowserStreamId(trackedSessionId);
        const parsedMedia = parseBrowserStreamFrame(eventData);
        if (parsedMedia) {
          const storeState = useSessionStreamingStore.getState();
          const existingEntry = storeState.liveStreams[trackedSessionId]?.[streamId];
          const resolvedLabel = normalizeStreamLabel(parsedMedia.label, eventData, existingEntry);
          const baseMetadata =
            parsedMedia.metadata && isRecord(parsedMedia.metadata) ? parsedMedia.metadata : {};
          const metadataWithLabel: Record<string, unknown> = {
            ...baseMetadata,
            label: resolvedLabel,
          };
          if (!metadataWithLabel.streamLabel) {
            metadataWithLabel.streamLabel = resolvedLabel;
          }

          const normalizedMedia = {
            ...parsedMedia,
            label: resolvedLabel,
            metadata: metadataWithLabel,
          };

      updateLiveStream(trackedSessionId, {
        streamId,
        title: resolvedLabel,
        media: normalizedMedia,
        streamType: 'browser',
        updatedAt: normalizedMedia.updatedAt,
            status: 'running',
            interaction: {
              actions: ['click', 'scroll', 'type'],
              target: 'browser',
              requiresFocus: true,
            },
          });
        }
        return;
      }

      if (event.type === 'annotation_stream') {
        const payload = (event.data || event) as Record<string, any>;
        const annotationIdRaw =
          typeof payload.annotationId === 'string' && payload.annotationId.trim().length
            ? payload.annotationId.trim()
            : `annotation-${Date.now().toString(36)}`;
        const streamId =
          typeof payload.streamId === 'string' && payload.streamId.trim().length > 0
            ? payload.streamId.trim()
            : getAnnotationStreamId(trackedSessionId, annotationIdRaw);
        const annotatedAssetPath =
          typeof payload.annotatedAssetPath === 'string' && payload.annotatedAssetPath.length
            ? payload.annotatedAssetPath
            : typeof payload.assetPath === 'string'
              ? payload.assetPath
              : '';
        const imageDataUrl =
          typeof payload.imageDataUrl === 'string' && payload.imageDataUrl.trim().length
            ? payload.imageDataUrl
            : null;
        const imageSrc = imageDataUrl ?? annotatedAssetPath ?? '';
        updateLiveStream(trackedSessionId, {
          streamId,
          title: payload.label || 'Annotation',
        media: {
          kind: 'image',
          src: imageSrc,
          mimeType: 'image/png',
          label: payload.label || 'Annotation',
          metadata: {
            streamId,
            imageDataUrl: imageDataUrl ?? undefined,
            annotation: {
              annotationId: annotationIdRaw,
                label: payload.label || 'Annotation',
                text: payload.text || payload.label || '',
                normalizedBoundingBox: payload.normalizedBoundingBox,
                boundingBox: payload.boundingBox,
                assetPath: payload.assetPath,
                annotatedAssetPath,
                imageWidth: payload.imageWidth,
                imageHeight: payload.imageHeight,
              imageDataUrl: imageDataUrl ?? undefined,
            },
          },
        },
        streamType: 'annotation',
        updatedAt: Date.now(),
        status: 'ended',
      });
        return;
      }

      if (event.type === 'browser_stream_end') {
        const eventData = (event.data || event) as Record<string, unknown>;
        const streamId =
          typeof eventData.streamId === 'string' && eventData.streamId.trim().length > 0
            ? eventData.streamId.trim()
            : getBrowserStreamId(trackedSessionId);
        const storeState = useSessionStreamingStore.getState();
        const existing = storeState.liveStreams[trackedSessionId]?.[streamId];
        if (existing) {
          const exitLabel = existing.title || BROWSER_STREAM_DEFAULT_LABEL;
          const exitMessage = 'Browser stream exited.';
          const nextMedia =
            existing.media && existing.media.kind === 'text'
              ? {
                  ...existing.media,
                  text: exitMessage,
                  metadata: {
                    ...(existing.media.metadata ?? {}),
                    statusMessage: exitMessage,
                  },
                }
              : {
                  kind: 'text' as const,
                  text: exitMessage,
                  label: exitLabel,
                  format: 'plain' as const,
                  metadata: {
                    statusMessage: exitMessage,
                  },
                };
          // Lock this stream to prevent status regression
          const streamKey = `${trackedSessionId}:${streamId}`;
          streamStatusLocksRef.current.add(streamKey);

          updateLiveStream(trackedSessionId, {
            ...existing,
            updatedAt: Date.now(),
            status: 'ended',
            media: nextMedia,
            interaction: null,
          });
        }
        // Removed hydration call to break circular loop
        return;
      }

      if (event.type === 'browser_console_stream_begin') {
        const streamId = getBrowserConsoleStreamId(trackedSessionId);
        clearLiveStream(trackedSessionId, streamId);
        const eventData = asRecord(event.data) ?? asRecord(event) ?? {};
        const labelRaw =
          typeof eventData?.toolName === 'string' && eventData.toolName.trim().length > 0
            ? eventData.toolName.trim()
            : null;
        const label = labelRaw ?? BROWSER_CONSOLE_STREAM_DEFAULT_LABEL;

        updateLiveStream(trackedSessionId, {
          streamId,
          title: label,
          media: {
            kind: 'text',
            text: 'Listening for console output…',
            label,
            format: 'plain',
            metadata: {
              streamSubtype: 'browser_console',
              statusMessage: 'Stream starting',
            },
          },
          streamType: 'browser',
          updatedAt: Date.now(),
          status: 'running',
          interaction: null,
        });
        return;
      }

      if (event.type === 'browser_console_stream_frame') {
        const streamId = getBrowserConsoleStreamId(trackedSessionId);
        const eventData = asRecord(event.data) ?? asRecord(event) ?? {};
        const storeState = useSessionStreamingStore.getState();
        const existing = storeState.liveStreams[trackedSessionId]?.[streamId];
        const existingText =
          existing && existing.media && existing.media.kind === 'text'
            ? (existing.media.text ?? '')
            : '';
        const existingMetadata =
          existing && existing.media && existing.media.kind === 'text'
            ? { ...(existing.media.metadata ?? {}) }
            : {};
        const payloadTextRaw =
          typeof eventData?.text === 'string'
            ? eventData.text
            : typeof eventData?.line === 'string'
              ? eventData.line
              : '';
        const payloadText = (payloadTextRaw ?? '').toString();
        const appendedText =
          payloadText.length > 0
            ? existingText
              ? `${existingText}\n${payloadText}`
              : payloadText
            : existingText;
        const combinedText = appendedText.slice(-MAX_BROWSER_CONSOLE_BUFFER);
        const label =
          existing?.title ??
          (existing && existing.media && existing.media.kind === 'text'
            ? existing.media.label ?? null
            : null) ??
          BROWSER_CONSOLE_STREAM_DEFAULT_LABEL;

        const metadata = {
          ...existingMetadata,
          streamSubtype: 'browser_console',
          statusMessage: 'Streaming console output',
        } as Record<string, unknown>;
        if (eventData?.sequence !== undefined) {
          metadata.sequence = eventData.sequence as unknown;
        }
        if (eventData?.level !== undefined) {
          metadata.level = eventData.level as unknown;
        }
        if (eventData?.timestamp !== undefined) {
          metadata.timestamp = eventData.timestamp as unknown;
        }
        if (eventData?.line !== undefined) {
          metadata.latestLine = eventData.line as unknown;
        }
        if (eventData?.args !== undefined) {
          metadata.args = eventData.args as unknown;
        }
        if (eventData?.location !== undefined) {
          metadata.location = eventData.location as unknown;
        }

        updateLiveStream(trackedSessionId, {
          streamId,
          title: label,
          media: {
            kind: 'text',
            text: combinedText,
            label,
            format: 'plain',
            metadata,
          },
          streamType: 'browser',
          updatedAt: Date.now(),
          status: 'running',
          interaction: null,
        });
        return;
      }

      if (event.type === 'browser_console_stream_end') {
        const streamId = getBrowserConsoleStreamId(trackedSessionId);
        const eventData = asRecord(event.data) ?? asRecord(event) ?? {};
        const storeState = useSessionStreamingStore.getState();
        const existing = storeState.liveStreams[trackedSessionId]?.[streamId];
        const label =
          existing?.title ??
          (existing && existing.media && existing.media.kind === 'text'
            ? existing.media.label ?? null
            : null) ??
          BROWSER_CONSOLE_STREAM_DEFAULT_LABEL;
        const reason =
          typeof eventData?.reason === 'string' && eventData.reason.trim().length > 0
            ? eventData.reason.trim()
            : 'ended';
        const message =
          typeof eventData?.message === 'string' && eventData.message.trim().length > 0
            ? eventData.message.trim()
            : reason === 'error'
              ? 'Console stream ended due to an error.'
              : 'Console stream ended.';
        const existingText =
          existing && existing.media && existing.media.kind === 'text'
            ? (existing.media.text ?? '')
            : '';
        const appendedText =
          message.length > 0
            ? existingText
              ? `${existingText}\n${message}`
              : message
            : existingText;
        const finalText = appendedText.slice(-MAX_BROWSER_CONSOLE_BUFFER);
        const metadata = {
          ...(existing && existing.media && existing.media.kind === 'text'
            ? (existing.media.metadata ?? {})
            : {}),
          streamSubtype: 'browser_console',
          statusMessage: message,
          reason,
        } as Record<string, unknown>;

        updateLiveStream(trackedSessionId, {
          streamId,
          title: label,
          media: {
            kind: 'text',
            text: finalText,
            label,
            format: 'plain',
            metadata,
          },
          streamType: 'browser',
          updatedAt: Date.now(),
          status: reason === 'error' ? 'error' : 'ended',
          interaction: null,
        });
        return;
      }

      if (event.type === 'desktop_stream_begin') {
        const eventData = (event.data || event) as Record<string, unknown>;
        const eventStreamId =
          typeof eventData.streamId === 'string' && eventData.streamId.trim().length > 0
            ? eventData.streamId.trim()
            : deriveDesktopStreamIdFromData(trackedSessionId, eventData);
        const rawLabel =
          (typeof eventData.label === 'string' && eventData.label.trim().length
            ? eventData.label.trim()
            : null) ??
          (typeof eventData.toolName === 'string' && eventData.toolName.trim().length
            ? eventData.toolName.trim()
            : null) ??
      (typeof eventData.windowTitle === 'string' && eventData.windowTitle.trim().length
        ? eventData.windowTitle.trim()
        : null) ??
      (typeof eventData.appName === 'string' && eventData.appName.trim().length
        ? eventData.appName.trim()
        : null) ??
      APP_STREAM_DEFAULT_LABEL;

    const metadata: Record<string, unknown> = {
      statusMessage: `Connecting to ${rawLabel} stream…`,
      streamId: eventStreamId,
    };
    if (eventData.windowNumber !== undefined) {
      metadata.windowNumber = eventData.windowNumber;
    }
    if (eventData.totalWindows !== undefined) {
      metadata.totalWindows = eventData.totalWindows;
    }
    if (eventData.windowId !== undefined) {
      metadata.windowId = eventData.windowId;
    }
    if (eventData.bounds !== undefined) {
      metadata.bounds = eventData.bounds;
    }

    const existingEntry =
      useSessionStreamingStore.getState().liveStreams[trackedSessionId]?.[eventStreamId];
    const resolvedLabel = normalizeStreamLabel(rawLabel, eventData, existingEntry);

    metadata.label = resolvedLabel;
    metadata.statusMessage = `Connecting to ${resolvedLabel} stream…`;
    if (!metadata.streamLabel) {
      metadata.streamLabel = resolvedLabel;
    }

    updateLiveStream(trackedSessionId, {
      streamId: eventStreamId,
      title: resolvedLabel,
      media: {
        kind: 'text',
        text: `Connecting to ${resolvedLabel} stream…`,
        label: resolvedLabel,
        format: 'plain',
        metadata,
      },
      streamType: 'app',
      updatedAt: Date.now(),
      status: 'running',
      interaction: {
        actions: ['click', 'scroll', 'type'],
        target: 'desktop',
        requiresFocus: true,
      },
    });
    return;
  }

  if (event.type === 'desktop_stream_frame') {
    const eventData = (event.data || event) as Record<string, unknown>;
    const streamId =
      typeof eventData.streamId === 'string' && eventData.streamId.trim().length > 0
        ? eventData.streamId.trim()
        : deriveDesktopStreamIdFromData(trackedSessionId, eventData);
    const parsedMedia = parseDesktopStreamFrame(eventData);
    if (parsedMedia) {
      const storeState = useSessionStreamingStore.getState();
      const existingEntry = storeState.liveStreams[trackedSessionId]?.[streamId];
      const resolvedLabel = normalizeStreamLabel(parsedMedia.label, eventData, existingEntry);

      const baseMetadata =
        parsedMedia.metadata && isRecord(parsedMedia.metadata) ? parsedMedia.metadata : {};
      const metadataWithLabel: Record<string, unknown> = {
        ...baseMetadata,
        label: resolvedLabel,
      };
      if (!metadataWithLabel.streamLabel) {
        metadataWithLabel.streamLabel = resolvedLabel;
      }

      const normalizedMedia = {
        ...parsedMedia,
        label: resolvedLabel,
        metadata: metadataWithLabel,
      };

      updateLiveStream(trackedSessionId, {
        streamId,
        title: resolvedLabel,
        media: normalizedMedia,
        streamType: 'app',
        updatedAt: normalizedMedia.updatedAt,
        status: 'running',
        interaction: {
          actions: ['click', 'scroll', 'type'],
          target: 'desktop',
          requiresFocus: true,
        },
      });
    }
    return;
  }

      if (event.type === 'desktop_stream_end') {
        const eventData = (event.data || event) as Record<string, unknown>;
        const streamId =
          typeof eventData.streamId === 'string' && eventData.streamId.trim().length > 0
            ? eventData.streamId.trim()
            : deriveDesktopStreamIdFromData(trackedSessionId, eventData);
        const storeState = useSessionStreamingStore.getState();
        const existing = storeState.liveStreams[trackedSessionId]?.[streamId];

        const reason = typeof eventData?.reason === 'string' ? eventData.reason : null;
        const message = typeof eventData?.message === 'string' ? eventData.message : null;
        const appName = typeof eventData?.appName === 'string' ? eventData.appName : null;

        const isError = reason === 'window_not_found' || reason === 'error';
        const finalMessage =
          message || (isError ? 'Desktop stream encountered an error.' : 'Desktop stream exited.');
        const label =
          appName || existing?.title || APP_STREAM_DEFAULT_LABEL;

        let nextMedia: LiveStreamEntry['media'];
        if (existing?.media) {
          if (existing.media.kind === 'text') {
            const existingText = existing.media.text ?? '';
            const appended = existingText
              ? `${existingText.trimEnd()}\n${finalMessage}`
              : finalMessage;
            nextMedia = {
              ...existing.media,
              text: appended,
              label,
              metadata: {
                ...(existing.media.metadata ?? {}),
                statusMessage: finalMessage,
                reason: reason ?? undefined,
              },
            };
          } else {
            nextMedia = {
              ...existing.media,
              metadata: {
                ...(existing.media.metadata ?? {}),
                statusMessage: finalMessage,
                reason: reason ?? undefined,
              },
            } as LiveStreamEntry['media'];
          }
        } else {
          nextMedia = {
            kind: 'text',
            text: finalMessage,
            label,
            format: 'plain',
            metadata: {
              statusMessage: finalMessage,
              reason: reason ?? undefined,
            },
          };
        }

        // Lock this stream to prevent status regression
        const streamKey = `${trackedSessionId}:${streamId}`;
        streamStatusLocksRef.current.add(streamKey);

        updateLiveStream(trackedSessionId, {
          streamId,
          title: label,
          media: nextMedia,
          streamType: 'app',
          updatedAt: Date.now(),
          status: isError ? 'error' : 'ended',
          interaction: null,
        });

        // Removed hydration call to break circular loop
        return;
      }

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
          return {
            id: executionId,
            toolName: toolData.toolName || toolData.name || previous?.toolName || 'tool',
            arguments: (toolData.arguments as Record<string, any>) ?? previous?.arguments ?? {},
            result: previous?.result ?? null,
            isError: false,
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

      if (!hideToolEvents && (event.type === 'tool_complete' || event.type === 'tool_error')) {
        if (!event.data || typeof event.data !== 'object') {
          return;
        }
        const phase = event.type === 'tool_complete' ? 'complete' : 'error';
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

          return {
            ...baseRecord,
            toolName: toolData.toolName || toolData.name || baseRecord.toolName,
            arguments: (toolData.arguments as Record<string, any>) ?? baseRecord.arguments,
            result: toolData.result ?? baseRecord.result ?? resultText,
            isError: phase === 'error',
            timestamp: eventTimestamp,
            metadata: mergedMetadata,
            requiresApproval: baseRecord.requiresApproval || requiresApprovalParam,
            approvalStatus:
              baseRecord.requiresApproval || requiresApprovalParam
                ? phase === 'error'
                  ? 'rejected'
                  : 'approved'
                : baseRecord.approvalStatus,
          };
        });
        return;
      }

      if (event.type === 'paused_action_created') {
        console.log('📥 [SessionDialogController] Received paused_action_created SSE event:', {
          event,
          sessionId: trackedSessionId,
        });
        if (!event.data || typeof event.data !== 'object') {
          console.warn(
            '⚠️ [SessionDialogController] paused_action_created with invalid data:',
            event
          );
          return;
        }
        const rawPausedAction = event.data as SessionPausedAction;
        const pausedAction: SessionPausedAction = {
          ...rawPausedAction,
          createdAt: ensureDate(rawPausedAction.createdAt),
          updatedAt: rawPausedAction.updatedAt ? ensureDate(rawPausedAction.updatedAt) : undefined,
        };
        console.log('✋ [SessionDialogController] Tool approval requested:', {
          actionId: pausedAction.id,
          toolName: pausedAction.tool?.name,
          status: pausedAction.status,
          sessionId: trackedSessionId,
          willSetPendingApproval: true,
        });
        setPendingToolApproval(pausedAction);
        console.log('✅ [SessionDialogController] Set pendingToolApproval state');
        return;
      }

      if (event.type === 'paused_action_resolved') {
        console.log('📥 [SessionDialogController] Received paused_action_resolved SSE event:', {
          event,
          sessionId: trackedSessionId,
        });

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

          console.log('✅ [SessionDialogController] Updating tool execution approval status:', {
            toolExecutionId,
            resolvedStatus,
            hasResult: !!(resolvedAction as any).result,
            hasReason: !!(resolvedAction as any).reason,
          });
        }

        setPendingToolApproval(null);
        setApprovingToolId(null);
        console.log('✅ [SessionDialogController] Cleared pendingToolApproval state');
        return;
      }

      if (event.type === 'session_paused') {
        // Session has been paused for approval - keep it active but don't close connection
        console.log('⏸️ [SessionDialogController] Session paused for approval:', {
          sessionId: trackedSessionId,
          pendingApprovals: event.pendingApprovals,
        });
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
        if (normalizedRole === 'user') {
          normalizedContent = stripSystemPromptPrefix(normalizedContent);
        }
        if (normalizedRole === 'assistant') {
          updateStreamingOutput(() => '');
          setLoading(false);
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
    ]
  );

  // No reconnection logic needed - SSE events flow automatically
  // Backend broadcasts all events to all connected clients

  const handleStream = useCallback(
    async (payload: {
      message: string;
      suppressUserMessageLog?: boolean;
      recordUserMessage?: boolean;
    }) => {
      const {
        message: userMessage,
        suppressUserMessageLog = false,
        recordUserMessage = true,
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

      const userMessageRecord: SessionMessage | null = shouldRecordUser
        ? ({
            role: 'user',
            content: trimmed,
            timestamp: new Date(),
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
          console.log('ℹ️ [SessionDialogController] Stream cancelled by user');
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

  const handleSendMessage = useCallback(async () => {
    const trimmed = message.trim();
    if (!trimmed) return;
    setMessage('');
    await handleStream({
      message: ensureAskPrefix(resolvedAgent?.name ?? agentId, trimmed),
    });
  }, [resolvedAgent?.name, agentId, handleStream, message]);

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

  const liveStreamMap = useSessionLiveStreams(sessionId);

  const liveStreams = useMemo(
    () => (liveStreamMap ? Object.values(liveStreamMap) : []),
    [liveStreamMap]
  );

  useEffect(() => {
    if (!sessionId || !currentSession?.liveStreamSnapshots) {
      return;
    }
    if (appliedSnapshotSessionsRef.current.has(sessionId)) {
      return;
    }

    const snapshots = Object.values(currentSession.liveStreamSnapshots)
      .map(snapshotToLiveStreamEntry)
      .filter((entry): entry is LiveStreamEntry => Boolean(entry));

    if (snapshots.length === 0) {
      return;
    }

    snapshots.forEach(entry => {
      updateLiveStream(sessionId, entry);
    });

    appliedSnapshotSessionsRef.current.add(sessionId);
  }, [sessionId, currentSession?.liveStreamSnapshots, updateLiveStream]);

  useEffect(() => {
    if (!sessionId) {
      return;
    }
    if (!isOpen) {
      appliedSnapshotSessionsRef.current.delete(sessionId);
      delete processedEventCountsRef.current[sessionId];
      delete liveProcessedEventBufferRef.current[sessionId];
    }
  }, [isOpen, sessionId]);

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
      delete processedEventCountsRef.current[targetSessionId];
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

  const abortStreaming = useCallback(async () => {
    const targetSessionId = sessionIdRef.current ?? storeSessionKey ?? null;
    if (!targetSessionId) {
      console.warn('⚠️ [abortStreaming] No session ID to stop');
      return;
    }

    // Just call backend API - backend will broadcast stop event via SSE
    try {
      console.log(`🛑 [abortStreaming] Stopping session: ${targetSessionId}`);
      const agentIdentifier = resolvedAgent?.id ?? agentId ?? null;
      const cancelPath = resolveCancelSessionPath(targetSessionId, agentIdentifier);
      if (!cancelPath) {
        throw new Error('Unable to resolve cancel session endpoint');
      }
      await api.call({
        method: 'POST',
        path: cancelPath,
      });
      console.log(`✅ [abortStreaming] Stop request sent for session: ${targetSessionId}`);
    } catch (error) {
      console.error('❌ [abortStreaming] Failed to stop session:', error);
    }

    // Reset local UI state only
    setLoading(false);
    setStreamingOutput('');
  }, [api, resolveCancelSessionPath, resolvedAgent?.id, agentId, storeSessionKey]);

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
    streamPreferences,
    reconnectSession,
  };
}

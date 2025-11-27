import {
  memo,
  useCallback,
  useDeferredValue,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import ReactDOM from 'react-dom';

import type {
  AgentConfig,
  Provider,
  SessionConversation,
  ToolExecutionRecord,
} from '@aglit-ai/types';
import { normalizeProviderInput, providerDisplayLabel } from '@aglit-ai/types';
import type { FileStreamHistoryEntry } from '@aglit-ai/types/dist/live-stream-types';
import { Bot, Monitor, Terminal as TerminalIcon } from 'lucide-react';

import api from '../../../hooks/api';
import { useAudioRecorder } from '../../../hooks/useAudioRecorder';
import { useIntervalRotation } from '../../../hooks/useIntervalRotation';
import { useToast } from '../../../hooks/useToast';
import { mapLiveStreamEntryToScreenCard } from '../../../services/live-stream/presentation';
import { usePageStore } from '../../../stores/pageStore';
import { useSessionHistoryStore } from '../../../stores/sessionHistoryStore';
import { ENABLE_SESSION_DEBUG_LOGS, sessionDebugLog } from '../../../utils/debugFlags';
import { usePerformanceMonitor } from '../../../utils/performanceMonitor';
import { dedupeToolExecutions } from '../../../utils/toolExecutionUtils';
import { useWhyDidYouUpdate } from '../../../utils/useWhyDidYouUpdate';
import { CopyableCodeSnippet } from '../../CopyableCodeSnippet';
import { Dialog } from '../../Dialog';
import type { SessionScreenCard } from '../../ToolActivityPanel';
import { ChatExportDialog } from '../ChatExportDialog';
import { ChatFollowUpPanel } from '../ChatFollowUpPanel';
import { ChatPublishDialog } from '../ChatPublishDialog';
import { ChatTimeline, type ChatTimelineItem } from '../ChatTimeline';
import { ChatLiveStreamWindow } from '../live-stream/ChatLiveStreamWindow';
import { LiveStreamDock } from '../live-stream/LiveStreamDock';
import { ChatDialogHeader } from './ChatDialogHeader';
import type { ChatDialogProps } from './types';
import type { AttachmentPayload } from './useChatDialogController';
import { useChatDialogController } from './useChatDialogController';

const ENABLE_CHAT_DIALOG_DEBUG_LOGS = false;
const ENABLE_CHAT_DIALOG_STREAM_DEBUG_LOGS = false;

const chatDialogDebugLog = (...args: unknown[]): void => {
  if (ENABLE_CHAT_DIALOG_DEBUG_LOGS) {
    console.log(...args);
  }
};

const chatDialogStreamLog = (...args: unknown[]): void => {
  if (ENABLE_CHAT_DIALOG_STREAM_DEBUG_LOGS) {
    console.log(...args);
  }
};

type PendingAttachmentState = {
  file: File;
  previewUrl: string | null;
};

const DEFAULT_FORMAT_TIMESTAMP = (value: Date | string): string => {
  try {
    const date = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(date.getTime())) {
      return String(value);
    }
    return date.toLocaleString();
  } catch {
    return String(value);
  }
};

const isUserInitiatedTool = (execution: ToolExecutionRecord | undefined | null): boolean => {
  if (!execution) {
    return false;
  }
  const directSource = (execution.metadata as Record<string, unknown> | undefined)?.source;
  if (typeof directSource === 'string' && directSource.toLowerCase() === 'user') {
    return true;
  }
  const resultMeta = (execution.result as any)?._meta;
  const resultSource =
    resultMeta && typeof resultMeta.source === 'string' ? resultMeta.source : undefined;
  if (resultSource && resultSource.toLowerCase() === 'user') {
    return true;
  }
  const fullToolData = (execution as any).fullToolData;
  const responseMeta =
    fullToolData && typeof fullToolData === 'object'
      ? (fullToolData.response?._meta as Record<string, unknown> | undefined)
      : undefined;
  const nestedSource =
    responseMeta && typeof responseMeta.source === 'string' ? responseMeta.source : undefined;
  return typeof nestedSource === 'string' && nestedSource.toLowerCase() === 'user';
};

const ThinkingStatusBanner = memo(({ agentName }: { agentName?: string | null }) => {
  const displayName = agentName && agentName.trim().length > 0 ? agentName.trim() : 'Agent';
  return (
    <div className="flex justify-start px-1 sm:px-3">
      <div className="w-full max-w-[720px] rounded-3xl border border-slate-800/70 bg-slate-900/80 px-4 py-4 shadow-[0_12px_32px_rgba(15,23,42,0.45)]">
        <div className="flex items-center gap-2 text-xs uppercase tracking-wide text-slate-200/85">
          <Bot size={14} className="text-emerald-400" />
          <span className="text-xs font-semibold uppercase text-emerald-300">{displayName}</span>
          <span className="text-xs text-emerald-200/80">thinking…</span>
          <span className="ml-auto flex gap-1">
            <span
              className="h-2 w-2 rounded-full bg-emerald-400 animate-bounce"
              style={{ animationDelay: '0ms' }}
            />
            <span
              className="h-2 w-2 rounded-full bg-emerald-400 animate-bounce"
              style={{ animationDelay: '150ms' }}
            />
            <span
              className="h-2 w-2 rounded-full bg-emerald-400 animate-bounce"
              style={{ animationDelay: '300ms' }}
            />
          </span>
        </div>
      </div>
    </div>
  );
});

const MAX_FOLLOW_UP_SUGGESTIONS = 6;
const SUGGEST_FOLLOW_UP_TOOL_IDS = new Set(['p1_system_suggest_follow_up']);

const normalizeToolIdentifier = (value: unknown): string => {
  if (typeof value !== 'string') {
    return '';
  }
  const trimmed = value.trim().toLowerCase();
  if (!trimmed) {
    return '';
  }
  const segments = trimmed.split('__').filter(Boolean);
  return segments.length > 0 ? segments[segments.length - 1] : trimmed;
};

const buildFileHistorySignature = (entries?: FileStreamHistoryEntry[] | null): string => {
  if (!entries || entries.length === 0) {
    return '';
  }
  return entries
    .map(entry => {
      const id = typeof entry.id === 'string' ? entry.id : '';
      const updatedAt = typeof entry.updatedAt === 'number' ? entry.updatedAt : 0;
      const summary = typeof entry.summary === 'string' ? entry.summary : '';
      return `${id}:${updatedAt}:${summary}`;
    })
    .join('|');
};

const fileHistoryListsEqual = (
  a?: FileStreamHistoryEntry[] | null,
  b?: FileStreamHistoryEntry[] | null
): boolean => buildFileHistorySignature(a) === buildFileHistorySignature(b);

const getCardFilePath = (card: SessionScreenCard): string | null => {
  const mediaMetadata =
    card.media && typeof card.media === 'object' && 'metadata' in card.media
      ? ((card.media as { metadata?: Record<string, unknown> | null }).metadata ?? null)
      : null;
  if (mediaMetadata && typeof mediaMetadata.filePath === 'string') {
    return mediaMetadata.filePath;
  }
  const thumbnailMetadata =
    card.thumbnail && typeof card.thumbnail === 'object' && 'metadata' in card.thumbnail
      ? ((card.thumbnail as { metadata?: Record<string, unknown> | null }).metadata ?? null)
      : null;
  if (thumbnailMetadata && typeof thumbnailMetadata.filePath === 'string') {
    return thumbnailMetadata.filePath;
  }
  if (typeof card.description === 'string') {
    const match = card.description.match(/`([^`]+)`/);
    if (match && match[1]) {
      return match[1];
    }
  }
  return null;
};

const normalizeFilePathKey = (value: string | null | undefined): string | null => {
  if (!value) {
    return null;
  }
  return value.replace(/\\/g, '/');
};

const mergeFileHistoryEntries = (
  primary: FileStreamHistoryEntry[] = [],
  secondary: FileStreamHistoryEntry[] = []
): FileStreamHistoryEntry[] => {
  if (secondary.length === 0) {
    return primary;
  }
  const map = new Map<string, FileStreamHistoryEntry>();
  [...primary, ...secondary].forEach(entry => {
    if (!entry) {
      return;
    }
    const key =
      entry.id && entry.id.trim().length > 0 ? entry.id : `${entry.updatedAt}-${entry.summary}`;
    if (!map.has(key)) {
      map.set(key, entry);
    }
  });
  return Array.from(map.values());
};

const resolveStreamAnnotationRecency = (card: SessionScreenCard): number => {
  const metadata =
    card.media && typeof card.media === 'object' && 'metadata' in card.media
      ? ((card.media as { metadata?: Record<string, unknown> | null }).metadata ?? null)
      : null;

  const isNumericTimestamp = (value: unknown): value is number =>
    typeof value === 'number' && Number.isFinite(value);

  const candidates: number[] = [];

  const lastAction =
    metadata && typeof metadata.lastAction === 'object' && metadata.lastAction !== null
      ? (metadata.lastAction as Record<string, unknown>)
      : null;
  const lastActionTimestamp = lastAction?.timestamp;
  if (isNumericTimestamp(lastActionTimestamp)) {
    candidates.push(lastActionTimestamp);
  }

  if (Array.isArray(metadata?.actionHistory)) {
    for (const action of metadata.actionHistory as Array<Record<string, unknown>>) {
      const candidate = action?.timestamp;
      if (isNumericTimestamp(candidate)) {
        candidates.push(candidate);
      }
    }
  }

  if (candidates.length > 0) {
    return Math.max(...candidates);
  }

  if (isNumericTimestamp(card.lastUpdatedAt)) {
    return card.lastUpdatedAt;
  }

  return card.timestamp?.getTime() ?? 0;
};

const resolveAssetEventFromExecution = (
  execution: ToolExecutionRecord
): { assetEvent: Record<string, any>; media: { kind?: string; [key: string]: any } } | null => {
  if (!execution) {
    return null;
  }
  const tryGet = (source: unknown) => {
    if (!source || typeof source !== 'object') {
      return null;
    }
    const record = source as Record<string, any>;
    const event = record.assetEvent;
    if (event && typeof event === 'object') {
      const media = (event as Record<string, any>).media;
      return media && typeof media === 'object'
        ? ({ assetEvent: event as Record<string, any>, media } as const)
        : null;
    }
    return null;
  };

  const candidates: Array<Record<string, any> | null | undefined> = [
    (execution as any)._meta as Record<string, any> | undefined,
    execution.metadata as Record<string, any> | undefined,
    ((execution.fullToolData as any)?.response?._meta ?? null) as Record<string, any> | null,
    ((execution.fullToolData as any)?._meta ?? null) as Record<string, any> | null,
  ];

  for (const candidate of candidates) {
    const resolved = tryGet(candidate);
    if (resolved) {
      return resolved;
    }
  }
  return null;
};

const buildFileHistoryFromToolExecutions = (
  executions?: ToolExecutionRecord[] | null
): Record<string, FileStreamHistoryEntry[]> => {
  if (!executions || executions.length === 0) {
    chatDialogDebugLog('[ChatDialog] buildFileHistoryFromToolExecutions: NO EXECUTIONS');
    return {};
  }

  const fileTools = executions.filter(e => e?.toolName?.includes('file'));
  chatDialogDebugLog('[ChatDialog] buildFileHistoryFromToolExecutions', {
    executionCount: executions.length,
    fileToolsCount: fileTools.length,
    fileToolNames: fileTools.map(e => e.toolName),
    fileToolsWithFullData: fileTools.filter(e => !!(e as any).fullToolData).length,
  });

  const map: Record<string, FileStreamHistoryEntry[]> = {};

  const appendEntry = (filePath: string, entry: FileStreamHistoryEntry) => {
    const key = normalizeFilePathKey(filePath);
    if (!key) {
      return;
    }
    const current = map[key] ?? [];
    map[key] = mergeFileHistoryEntries(current, [entry]);
  };

  executions.forEach(execution => {
    if (!execution) {
      return;
    }

    // Debug logging for file tools before resolution
    if (execution.toolName?.includes('file')) {
      const fullToolData = (execution as any).fullToolData;
      chatDialogDebugLog('[ChatDialog] Processing file tool BEFORE resolution', {
        toolName: execution.toolName,
        executionId: execution.id,
        hasMeta: !!(execution as any)._meta,
        hasMetadata: !!execution.metadata,
        hasFullToolData: !!fullToolData,
        fullToolDataKeys: fullToolData ? Object.keys(fullToolData) : [],
        hasFullToolDataResponse: !!fullToolData?.response,
        hasFullToolDataResponseMeta: !!fullToolData?.response?._meta,
        hasFullToolDataResponseAssetEvent: !!fullToolData?.response?._meta?.assetEvent,
      });
    }

    const resolved = resolveAssetEventFromExecution(execution);
    if (!resolved) {
      if (execution.toolName?.includes('file')) {
        chatDialogDebugLog('[ChatDialog] No assetEvent resolved for file tool', {
          toolName: execution.toolName,
          hasMeta: !!(execution as any)._meta,
          hasMetadata: !!execution.metadata,
          hasFullToolData: !!(execution as any).fullToolData,
        });
      }
      return;
    }
    const { assetEvent, media } = resolved;
    if (!media || media.kind !== 'text') {
      return;
    }
    const metadata = media.metadata as Record<string, unknown> | null | undefined;
    const filePath =
      (typeof metadata?.filePath === 'string' && metadata.filePath) ||
      (typeof assetEvent.title === 'string' ? assetEvent.title : null);
    if (!filePath) {
      return;
    }

    const updatedAt = (() => {
      const timestamp = execution.timestamp;
      if (timestamp instanceof Date) {
        return timestamp.getTime();
      }
      if (typeof timestamp === 'number') {
        return timestamp;
      }
      if (typeof timestamp === 'string') {
        const parsed = Date.parse(timestamp);
        if (!Number.isNaN(parsed)) {
          return parsed;
        }
      }
      return Date.now();
    })();

    const diffTextFromMetadata =
      typeof metadata?.diffText === 'string' && metadata.diffText.trim().length > 0
        ? (metadata.diffText as string)
        : null;
    const diffTextFromAssetEvent =
      typeof (assetEvent as { diffText?: string }).diffText === 'string'
        ? ((assetEvent as { diffText?: string }).diffText as string)
        : null;
    const finalDiffText = diffTextFromMetadata || diffTextFromAssetEvent;

    const beforeSnapshotFromMetadata =
      typeof metadata?.beforeSnapshot === 'string' ? (metadata.beforeSnapshot as string) : null;

    chatDialogDebugLog('[ChatDialog] Creating file history entry', {
      filePath,
      toolName: execution.toolName,
      hasDiffInMetadata: !!diffTextFromMetadata,
      hasDiffInAssetEvent: !!diffTextFromAssetEvent,
      finalHasDiff: !!finalDiffText,
      diffLength: finalDiffText?.length ?? 0,
      hasBeforeSnapshot: !!beforeSnapshotFromMetadata,
      beforeSnapshotLength: beforeSnapshotFromMetadata?.length ?? 0,
      metadataKeys: metadata ? Object.keys(metadata).slice(0, 10) : [],
    });

    const entry: FileStreamHistoryEntry = {
      id:
        (typeof metadata?.eventId === 'string' && metadata.eventId.trim().length > 0
          ? metadata.eventId.trim()
          : execution.id || `${filePath}-${updatedAt}`) ?? `${filePath}-${updatedAt}`,
      summary:
        typeof assetEvent.message === 'string' && assetEvent.message.trim().length > 0
          ? assetEvent.message.trim()
          : (execution.toolName ?? 'File updated'),
      operation:
        typeof metadata?.operation === 'string' && metadata.operation.trim().length > 0
          ? metadata.operation.trim()
          : null,
      updatedAt,
      snapshotText: media.text ?? '',
      snapshotFormat: media.format ?? null,
      beforeSnapshot: beforeSnapshotFromMetadata,
      diffText: finalDiffText,
      diffFormat:
        typeof metadata?.diffFormat === 'string' && metadata.diffFormat.trim().length > 0
          ? (metadata.diffFormat as string)
          : typeof (assetEvent as { diffFormat?: string }).diffFormat === 'string'
            ? ((assetEvent as { diffFormat?: string }).diffFormat as string)
            : null,
      metadata: metadata ?? null,
    };

    appendEntry(filePath, entry);
  });

  return map;
};

const TRUNCATION_MARKER = '... [Output truncated';

const collectToolExecutionsFromTimeline = (items: ChatTimelineItem[]): ToolExecutionRecord[] => {
  if (!items || items.length === 0) {
    return [];
  }
  const executions: ToolExecutionRecord[] = [];
  items.forEach(item => {
    if (item.type === 'message' && Array.isArray(item.data?.tools)) {
      item.data.tools.forEach((tool: ToolExecutionRecord | undefined | null) => {
        if (tool) {
          executions.push(tool);
        }
      });
    } else if (item.type === 'tool' && item.data) {
      executions.push(item.data as ToolExecutionRecord);
    }
  });
  return executions;
};

const buildFileHistoryFromTimeline = (
  items: ChatTimelineItem[]
): Record<string, FileStreamHistoryEntry[]> => {
  const timelineExecutions = collectToolExecutionsFromTimeline(items);
  return buildFileHistoryFromToolExecutions(timelineExecutions);
};

type StoredStreamLayoutState = {
  minimized?: string[];
  expanded?: string | null;
};

const normalizeIdList = (value: unknown): string[] => {
  if (!Array.isArray(value)) {
    return [];
  }
  const normalized = value
    .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    .map(item => item.trim());
  return Array.from(new Set(normalized));
};

const sanitizeStoredLayoutState = (
  raw: StoredStreamLayoutState | null | undefined
): StoredStreamLayoutState | null => {
  if (!raw) {
    return null;
  }
  const minimized = normalizeIdList(raw.minimized);
  const expandedValue =
    typeof raw.expanded === 'string' && raw.expanded.trim().length > 0 ? raw.expanded.trim() : null;
  return {
    minimized: minimized.length > 0 ? minimized : undefined,
    expanded: expandedValue,
  };
};

const fetchStreamLayoutState = async (
  agentId: string,
  sessionId: string
): Promise<StoredStreamLayoutState | null> => {
  if (!agentId || !sessionId) {
    return null;
  }
  try {
    const encodedAgent = encodeURIComponent(agentId);
    const encodedSession = encodeURIComponent(sessionId);
    const response = await api.call<{
      success: boolean;
      layout?: StoredStreamLayoutState | null;
    }>({
      method: 'GET',
      path: `/session-layouts/${encodedAgent}/${encodedSession}`,
    });
    if (!response?.success) {
      return null;
    }
    return sanitizeStoredLayoutState(response.layout);
  } catch (error) {
    console.warn('[ChatDialog] Failed to load stream layout state:', error);
    return null;
  }
};

const persistStreamLayoutState = async (
  agentId: string,
  sessionId: string,
  state: StoredStreamLayoutState
): Promise<void> => {
  if (!agentId || !sessionId) {
    return;
  }
  const normalized = sanitizeStoredLayoutState(state) ?? { expanded: null };
  try {
    const encodedAgent = encodeURIComponent(agentId);
    const encodedSession = encodeURIComponent(sessionId);
    await api.call({
      method: 'PUT',
      path: `/session-layouts/${encodedAgent}/${encodedSession}`,
      body: normalized,
    });
  } catch (error) {
    console.warn('[ChatDialog] Failed to persist stream layout state:', error);
  }
};

const stripTruncationNotice = (value: string | null | undefined): string => {
  if (!value) {
    return '';
  }
  const markerIndex = value.indexOf(TRUNCATION_MARKER);
  if (markerIndex === -1) {
    return value;
  }
  return value.slice(0, markerIndex).trimEnd();
};

const toTimestamp = (value: unknown): number | null => {
  if (!value) {
    return null;
  }
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === 'string') {
    const candidate = new Date(value);
    const ms = candidate.getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  return null;
};

const sanitizeSuggestionList = (input: unknown): string[] => {
  if (!Array.isArray(input)) {
    return [];
  }
  const seen = new Set<string>();
  const normalized: string[] = [];
  input.forEach(entry => {
    if (typeof entry !== 'string') {
      return;
    }
    const trimmed = entry.trim();
    if (!trimmed) {
      return;
    }
    const key = trimmed.toLowerCase();
    if (seen.has(key)) {
      return;
    }
    seen.add(key);
    normalized.push(trimmed);
  });
  return normalized.slice(0, MAX_FOLLOW_UP_SUGGESTIONS);
};

const extractSuggestionsFromValue = (
  value: unknown,
  visited: Set<unknown> = new Set()
): string[] | null => {
  if (value === null || typeof value === 'undefined') {
    return null;
  }

  if (Array.isArray(value)) {
    for (const entry of value) {
      const nested = extractSuggestionsFromValue(entry, visited);
      if (nested && nested.length > 0) {
        return nested;
      }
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

  if (Array.isArray(record.followUpSuggestions)) {
    const direct = sanitizeSuggestionList(record.followUpSuggestions);
    if (direct.length > 0) {
      return direct;
    }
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
    if (!source) {
      continue;
    }
    const nested = extractSuggestionsFromValue(source, visited);
    if (nested && nested.length > 0) {
      return nested;
    }
  }

  return null;
};

const collectFollowUpSuggestions = (
  execution: ToolExecutionRecord
): { suggestions: string[]; timestamp: number | null } | null => {
  const rawResolvedId =
    typeof execution.metadata?.resolvedToolId === 'string'
      ? execution.metadata.resolvedToolId
      : execution.toolName;
  let normalizedId = normalizeToolIdentifier(rawResolvedId);
  if (!normalizedId) {
    normalizedId = normalizeToolIdentifier(execution.toolName);
  }
  if (!SUGGEST_FOLLOW_UP_TOOL_IDS.has(normalizedId)) {
    return null;
  }

  const candidateSources: unknown[] = [
    execution.result,
    (execution as any).fullToolData,
    execution.metadata,
  ];

  let suggestions: string[] | null = null;

  for (const source of candidateSources) {
    const extracted = extractSuggestionsFromValue(source);
    if (extracted && extracted.length > 0) {
      suggestions = sanitizeSuggestionList(extracted);
      if (suggestions.length > 0) {
        break;
      }
    }
  }

  if (!suggestions || suggestions.length === 0) {
    return null;
  }

  const timestamp =
    toTimestamp((execution as any).timestamp) ??
    toTimestamp((execution.metadata as any)?.timestamp) ??
    null;

  return {
    suggestions,
    timestamp,
  };
};

function stripPrependedSystemPrompt(content: string | undefined | null): {
  text: string;
  stripped: boolean;
} {
  const stripLeadingRoleLabel = (value: string): string => {
    const trimmed = value.trimStart();
    if (/^(user|assistant):/i.test(trimmed)) {
      return trimmed.slice(trimmed.indexOf(':') + 1).trimStart();
    }
    return trimmed;
  };

  if (typeof content !== 'string') {
    return { text: '', stripped: false };
  }

  const trimmed = content.trimStart();
  const hasSystemPrefix = trimmed.toLowerCase().startsWith('system:');
  if (!hasSystemPrefix) {
    const cleaned = stripLeadingRoleLabel(trimmed);
    const stripped = cleaned !== content;
    return { text: cleaned, stripped };
  }

  const normalized = trimmed.replace(/\r\n/g, '\n');
  const delimiterIndex = normalized.indexOf('\n\n');
  if (delimiterIndex === -1) {
    return {
      text: stripLeadingRoleLabel(normalized.slice(normalized.indexOf(':') + 1)),
      stripped: true,
    };
  }

  const remainder = normalized.slice(delimiterIndex + 2);
  if (!remainder.trim()) {
    return { text: '', stripped: true };
  }

  return { text: stripLeadingRoleLabel(remainder), stripped: true };
}

const formatFileSize = (bytes: number): string => {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return '0 B';
  }
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  const formatted =
    value >= 10 || unitIndex === 0 ? Math.round(value).toString() : value.toFixed(1);
  return `${formatted} ${units[unitIndex]}`;
};

const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024; // 5 MB guardrail

function buildTimelineItems(
  session: SessionConversation | null,
  hideToolEvents: boolean
): ChatTimelineItem[] {
  if (!session) return [];
  const items: ChatTimelineItem[] = [];

  if (session.messages) {
    session.messages.forEach(message => {
      if (message.role === 'system') {
        return;
      }
      let displayMessage = message;
      if (typeof message.content === 'string') {
        const { text, stripped } = stripPrependedSystemPrompt(message.content);
        const sanitized = stripTruncationNotice(text);
        if (stripped || sanitized !== message.content) {
          displayMessage = {
            ...message,
            content: sanitized,
          };
        }
      }
      items.push({
        type: 'message',
        timestamp: new Date(message.timestamp),
        data: displayMessage,
      });
    });
  }

  if (!hideToolEvents && session.toolExecutions) {
    const dedupedExecutions = dedupeToolExecutions(
      session.toolExecutions,
      session.metadata?.provider
    );
    dedupedExecutions.forEach(execution => {
      // Skip user-initiated tools - they're now logged as user messages
      if (isUserInitiatedTool(execution)) {
        return;
      }
      items.push({ type: 'tool', timestamp: new Date(execution.timestamp), data: execution });
    });
  }

  items.sort((a, b) => a.timestamp.getTime() - b.timestamp.getTime());

  // Associate tools with their preceding assistant message based on timestamp proximity
  const timeline: ChatTimelineItem[] = [];
  const syntheticToolPlaceholders: ChatTimelineItem[] = [];
  const addedToolKeys = new Set<string>(); // Track which tools have been added to prevent duplicates
  const pendingTools: Array<{
    key: string;
    execution: ToolExecutionRecord;
    timestamp: number;
  }> = [];

  const insertSyntheticAssistantMessage = (timestampMs: number): number => {
    const syntheticTimestamp = new Date(timestampMs);
    const syntheticMessage: ChatTimelineItem = {
      type: 'message',
      timestamp: syntheticTimestamp,
      data: {
        role: 'assistant',
        content: '',
        timestamp: syntheticTimestamp,
        metadata: {
          synthetic: true,
        },
        tools: [],
      },
    };

    const pushPlaceholder = () => {
      timeline.push(syntheticMessage);
      syntheticToolPlaceholders.push(syntheticMessage);
      return timeline.length - 1;
    };

    if (timeline.length === 0 || timeline[timeline.length - 1].timestamp.getTime() <= timestampMs) {
      return pushPlaceholder();
    }

    for (let i = 0; i < timeline.length; i += 1) {
      if (timeline[i].timestamp.getTime() > timestampMs) {
        timeline.splice(i, 0, syntheticMessage);
        syntheticToolPlaceholders.push(syntheticMessage);
        return i;
      }
    }

    syntheticToolPlaceholders.push(syntheticMessage);
    timeline.push(syntheticMessage);
    return timeline.length - 1;
  };

  const transferSyntheticToolsToMessage = (messageItem: ChatTimelineItem) => {
    if (syntheticToolPlaceholders.length === 0) {
      return;
    }

    for (let i = syntheticToolPlaceholders.length - 1; i >= 0; i -= 1) {
      const placeholder = syntheticToolPlaceholders[i];
      if (placeholder.timestamp.getTime() > messageItem.timestamp.getTime()) {
        continue;
      }

      const placeholderTools = Array.isArray((placeholder.data as any)?.tools)
        ? ([...(placeholder.data as any).tools] as ToolExecutionRecord[])
        : [];
      if (placeholderTools.length > 0) {
        const currentTools = Array.isArray((messageItem.data as any)?.tools)
          ? ([...(messageItem.data as any).tools] as ToolExecutionRecord[])
          : [];
        (messageItem.data as any).tools = [...placeholderTools, ...currentTools];
      }

      const placeholderIndex = timeline.indexOf(placeholder);
      if (placeholderIndex !== -1) {
        timeline.splice(placeholderIndex, 1);
      }
      syntheticToolPlaceholders.splice(i, 1);
    }
  };

  for (const item of items) {
    if (item.type === 'message') {
      const existingTools =
        item.data && Array.isArray((item.data as any).tools) ? [...(item.data as any).tools] : [];
      if (existingTools.length > 0) {
        existingTools.forEach(existingTool => {
          if (!existingTool) return;
          const idKey =
            typeof existingTool.id === 'string' && existingTool.id.trim().length > 0
              ? `id:${existingTool.id.trim()}`
              : null;
          const toolName =
            typeof existingTool.toolName === 'string' ? existingTool.toolName : 'tool';
          const timestampMs =
            existingTool.timestamp instanceof Date
              ? existingTool.timestamp.getTime()
              : typeof existingTool.timestamp === 'string' ||
                  typeof existingTool.timestamp === 'number'
                ? new Date(existingTool.timestamp).getTime()
                : item.timestamp.getTime();
          const roundedTimestamp = Number.isFinite(timestampMs)
            ? Math.floor(timestampMs / 1000)
            : Math.floor(item.timestamp.getTime() / 1000);
          const derivedKey = `${toolName}-${roundedTimestamp}`;
          addedToolKeys.add(idKey ?? derivedKey);
        });
      }
      const messageEntry: ChatTimelineItem = {
        ...item,
        data: {
          ...item.data,
          tools: existingTools,
        },
      };
      timeline.push(messageEntry);
      if (
        messageEntry.data.role === 'assistant' &&
        !(messageEntry.data?.metadata && messageEntry.data.metadata.synthetic === true)
      ) {
        transferSyntheticToolsToMessage(messageEntry);
      }

      // Attach any pending tools waiting for the next assistant response
      if (messageEntry.data.role === 'assistant' && pendingTools.length > 0) {
        const messageTimestamp = messageEntry.timestamp.getTime();
        const attachable: typeof pendingTools = [];
        const remaining: typeof pendingTools = [];

        pendingTools.forEach(pending => {
          // Allow small negative skew (tool slightly after message timestamp due to clock drift)
          if (messageTimestamp + 15000 >= pending.timestamp) {
            attachable.push(pending);
          } else {
            remaining.push(pending);
          }
        });

        if (attachable.length > 0) {
          messageEntry.data.tools = messageEntry.data.tools || [];
          attachable.forEach(pending => {
            messageEntry.data.tools.push(pending.execution);
            addedToolKeys.add(pending.key);
          });
        }

        pendingTools.length = 0;
        pendingTools.push(...remaining);
      }
    } else if (item.type === 'tool') {
      const execution = item.data as ToolExecutionRecord;

      const timestampMs = new Date(execution.timestamp).getTime();
      const roundedTimestamp = Math.floor(timestampMs / 1000);
      const derivedKey = `${execution.toolName}-${roundedTimestamp}`;
      const toolKey =
        typeof execution.id === 'string' && execution.id.trim().length > 0
          ? `id:${execution.id.trim()}`
          : derivedKey;

      // Skip if this tool has already been added to a message
      if (addedToolKeys.has(toolKey)) {
        continue;
      }

      // All tools are always shown as badges on messages, never as standalone cards
      // Find the closest preceding assistant message by timestamp
      let targetMessageIndex: number | null = null;
      const toolTimestamp = item.timestamp.getTime();

      for (let i = timeline.length - 1; i >= 0; i--) {
        const timelineItem = timeline[i];
        if (timelineItem.type === 'message') {
          const messageTimestamp = timelineItem.timestamp.getTime();

          // Found an assistant message that precedes this tool
          // Don't stop at user messages - tools can belong to earlier assistant messages
          if (timelineItem.data.role === 'assistant' && messageTimestamp <= toolTimestamp) {
            targetMessageIndex = i;
            break;
          }
        }
      }

      if (targetMessageIndex !== null) {
        // Attach tool to the target assistant message
        const messageItem = timeline[targetMessageIndex];
        if (!messageItem.data.tools) {
          messageItem.data.tools = [];
        }
        messageItem.data.tools.push(execution);
        addedToolKeys.add(toolKey); // Mark this tool as added
      } else {
        const syntheticIndex = insertSyntheticAssistantMessage(toolTimestamp);
        const messageItem = timeline[syntheticIndex];
        if (!messageItem.data.tools) {
          messageItem.data.tools = [];
        }
        messageItem.data.tools.push(execution);
        addedToolKeys.add(toolKey);
      }
    }
  }

  if (pendingTools.length > 0) {
    pendingTools.forEach(pending => {
      let candidateIndex = -1;
      let candidateDiff = Number.POSITIVE_INFINITY;
      for (let i = 0; i < timeline.length; i += 1) {
        const timelineItem = timeline[i];
        if (timelineItem.type !== 'message' || timelineItem.data.role !== 'assistant') {
          continue;
        }
        const diff = Math.abs(timelineItem.timestamp.getTime() - pending.timestamp);
        if (diff < candidateDiff) {
          candidateDiff = diff;
          candidateIndex = i;
        }
      }

      if (candidateIndex >= 0) {
        const messageItem = timeline[candidateIndex];
        const targetTools = messageItem.data.tools ?? [];
        targetTools.push(pending.execution);
        messageItem.data.tools = targetTools;
        addedToolKeys.add(pending.key);
      } else {
        const syntheticIndex = insertSyntheticAssistantMessage(pending.timestamp);
        const messageItem = timeline[syntheticIndex];
        const targetTools = messageItem.data.tools ?? [];
        targetTools.push(pending.execution);
        messageItem.data.tools = targetTools;
        addedToolKeys.add(pending.key);
      }
    });

    pendingTools.length = 0;
  }

  return timeline;
}

function getLatestAssistantMessage(
  timeline: ChatTimelineItem[]
): SessionConversation['messages'][number] | null {
  for (let index = timeline.length - 1; index >= 0; index -= 1) {
    const entry = timeline[index];
    if (entry.type === 'message' && entry.data?.role === 'assistant') {
      return entry.data;
    }
  }
  return null;
}

function collectToolNames(executions: ToolExecutionRecord[] | undefined): string[] {
  if (!executions) return [];
  const names = new Set<string>();
  executions.forEach(execution => {
    if (execution.toolName) {
      names.add(execution.toolName);
    }
  });
  return Array.from(names).sort();
}

function createPlaceholderSession({
  agentId,
  agentName,
  provider,
}: {
  agentId: string;
  agentName: string;
  provider: Provider;
}): SessionConversation {
  const timestamp = new Date();
  return {
    id: `pending-session-${agentId}`,
    agentId,
    agentName,
    sessionPath: '',
    startTime: timestamp,
    lastActivity: timestamp,
    title: '',
    messages: [],
    toolExecutions: [],
    metadata: {
      provider,
    },
    pausedAction: null,
  };
}

const isStreamCardReady = (card: SessionScreenCard): boolean => {
  if (!card.streamId) {
    chatDialogStreamLog('[ChatDialog] stream card missing streamId', card);
    return false;
  }

  const media = card.media;
  if (!media) {
    const ready = Boolean(card.thumbnailPath || card.recordingPath);
    if (!ready) {
      chatDialogStreamLog('[ChatDialog] stream card missing media, thumbnail, and recording', card);
    }
    return ready;
  }

  if (media.kind === 'text') {
    const text = stripTruncationNotice(media.text ?? '');
    if (text.trim().length > 0) {
      return true;
    }

    const metadataRecord =
      media.metadata && typeof media.metadata === 'object'
        ? (media.metadata as Record<string, unknown>)
        : null;
    const hasTerminalBacklogPath = Boolean(
      metadataRecord &&
        typeof metadataRecord.terminalBacklogPath === 'string' &&
        metadataRecord.terminalBacklogPath.trim().length > 0
    );

    if (
      hasTerminalBacklogPath &&
      (card.kind === 'terminal' || card.streamId.includes('terminal'))
    ) {
      chatDialogStreamLog('[ChatDialog] text media empty but backlog available', {
        streamId: card.streamId,
      });
      return true;
    }

    chatDialogStreamLog('[ChatDialog] text media empty', { streamId: card.streamId });
    return false;
  }

  if (media.kind === 'image' || media.kind === 'video') {
    const ready = Boolean(media.src && media.src.trim().length > 0);
    if (!ready) {
      chatDialogStreamLog('[ChatDialog] media missing src', {
        streamId: card.streamId,
        kind: media.kind,
        metadata: media.metadata,
      });
    }
    return ready;
  }

  return true;
};

export const ChatDialog = memo(function ChatDialog(props: ChatDialogProps) {
  // Debug re-renders
  useWhyDidYouUpdate('ChatDialog', props);

  const {
    allowSessionActions = true,
    messagePlaceholder,
    isOpen,
    agentId,
    provider,
    useOverlayChrome = false,
    useCardChrome = true,
    layout = 'desktop',
    allowAgentNavigation = true,
    headerVariant = 'default',
    showInlineLiveStreamDock = true,
    onBack,
    providerArgs,
    containerClassName = '',
    onSessionIdChange,
    hideHeader = false,
    initialSession = null,
  } = props;

  const {
    message,
    setMessage,
    loading,
    sessionId,
    agent,
    currentSession,
    examplePhrases,
    streamingOutput,
    errorBanner,
    clearErrorBanner,
    pendingToolApproval,
    approvingToolId,
    liveStreams,
    canSend,
    handleApproveTool,
    handleRejectTool,
    handleSendMessage,
    handleExamplePhraseClick,
    resetAndClose,
    abortStreaming,
    isStreamActive,
    isBackendSessionActive,
    reconnectSession,
    handleQueueMessage,
    queuedMessages,
    queuedPendingCount,
    queueing,
  } = useChatDialogController({ ...props, providerArgs });

  const [publishDialogOpen, setPublishDialogOpen] = useState(false);
  const [publishAgentConfig, setPublishAgentConfig] = useState<AgentConfig | null>(null);
  const [publishLoading, setPublishLoading] = useState(false);
  const [exportDialogOpen, setExportDialogOpen] = useState(false);
  const [copyStatus, setCopyStatus] = useState<'idle' | 'copied' | 'error'>('idle');
  const [docsDialogOpen, setDocsDialogOpen] = useState(false);
  const [docsTab, setDocsTab] = useState<'overview' | 'api'>('overview');
  const [closeResourcesLoading, setCloseResourcesLoading] = useState(false);
  const [renameDialogOpen, setRenameDialogOpen] = useState(false);
  const [renameValue, setRenameValue] = useState('');
  const [renameSubmitting, setRenameSubmitting] = useState(false);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [deleteSubmitting, setDeleteSubmitting] = useState(false);
  const [viewConfigDialogOpen, setViewConfigDialogOpen] = useState(false);
  const [viewConfigTab, setViewConfigTab] = useState<'session' | 'tools' | 'profiles'>('session');
  const [approvalDialogDismissed, setApprovalDialogDismissed] = useState(false);
  const { error: showError } = useToast();
  const setCurrentView = usePageStore(state => state.setCurrentView);
  const refreshSessionHistory = useSessionHistoryStore(state => state.loadRecentConversations);
  const sessionTitle = useMemo(
    () => currentSession?.title ?? initialSession?.title ?? 'Session',
    [currentSession?.title, initialSession?.title]
  );

  const sessionProfiles = useMemo(() => {
    const profiles = currentSession?.metadata?.profiles;
    const browserProfileId =
      profiles?.browserProfileId ??
      (currentSession as any)?.profiles?.browserProfileId ??
      undefined;
    const terminalProfileId =
      profiles?.terminalProfileId ??
      (currentSession as any)?.profiles?.terminalProfileId ??
      undefined;
    return {
      browserProfileId,
      terminalProfileId,
    };
  }, [currentSession]);

  const toolSummary = useMemo(() => {
    const executions = currentSession?.toolExecutions ?? [];
    const counts = new Map<string, number>();
    executions.forEach(exec => {
      const name = exec?.toolName ?? 'Unknown Tool';
      counts.set(name, (counts.get(name) ?? 0) + 1);
    });
    return Array.from(counts.entries()).map(([name, count]) => ({ name, count }));
  }, [currentSession?.toolExecutions]);

  useEffect(() => {
    if (renameDialogOpen) {
      setRenameValue(sessionTitle);
    }
  }, [renameDialogOpen, sessionTitle]);
  const docsServerPort = useMemo(() => {
    if (typeof window !== 'undefined') {
      const fromWindow = (window as any).AGLIT_SERVER_PORT;
      if (typeof fromWindow === 'string' && fromWindow.trim().length > 0) {
        return fromWindow.trim();
      }
      if (typeof fromWindow === 'number') {
        return String(fromWindow);
      }
    }
    if (typeof process !== 'undefined' && process?.env) {
      const envPort =
        (typeof process.env.SERVER_PORT === 'string' && process.env.SERVER_PORT.trim()) ||
        (typeof process.env.PORT === 'string' && process.env.PORT.trim());
      if (envPort) {
        return envPort;
      }
    }
    return '49117';
  }, []);

  useEffect(() => {
    if (pendingToolApproval) {
      setApprovalDialogDismissed(false);
    }
  }, [pendingToolApproval?.id]);
  const sessionDocsApiBaseUrl = useMemo(
    () => `http://localhost:${docsServerPort}`,
    [docsServerPort]
  );
  const createChatCurlSnippet = useMemo(
    () =>
      [
        `curl -X POST ${sessionDocsApiBaseUrl}/agents/root-agent/tools/execute \\`,
        `  -H 'Content-Type: application/json' \\`,
        "  -d '{",
        '    "jsonrpc": "2.0",',
        '    "id": "create-chat-cli",',
        '    "params": {',
        '      "name": "p1_system_create_chat",',
        '      "arguments": {',
        '        "agent_id": "root-agent",',
        '        "initial_text": "Spin up a chat that triages my PagerDuty incidents.",',
        '        "context": "You are the hidden incident orchestration guide.",',
        '        "attachments": [',
        '          {"path": "/Users/me/incidents.md", "label": "PagerDuty digest"}',
        '        ],',
        '        "x_aglit_ai_tool_reason": "Docs demo: seed chat via CLI"',
        '      }',
        '    },',
        '    "context": {',
        '      "sessionId": "seed-cli-session",',
        '      "agentId": "root-agent"',
        '    },',
        '    "_meta": {',
        '      "sessionId": "seed-cli-session"',
        '    }',
        "  }'",
      ].join('\n'),
    [sessionDocsApiBaseUrl]
  );
  const followUpCurlSnippet = useMemo(
    () =>
      [
        `curl -X POST ${sessionDocsApiBaseUrl}/agents/root-agent/tools/execute \\`,
        `  -H 'Content-Type: application/json' \\`,
        "  -d '{",
        '    "jsonrpc": "2.0",',
        '    "id": "follow-up-cli",',
        '    "params": {',
        '      "name": "p1_system_send_follow_up_chat",',
        '      "arguments": {',
        '        "agent_id": "root-agent",',
        '        "session_id": "session-from-create-chat",',
        '        "follow_up_text": "Summarize any open incidents.",',
        '        "history_limit": 20,',
        '        "x_aglit_ai_tool_reason": "Docs demo: send follow-up via CLI"',
        '      }',
        '    },',
        '    "context": {',
        '      "sessionId": "seed-cli-session",',
        '      "agentId": "root-agent"',
        '    },',
        '    "_meta": {',
        '      "sessionId": "seed-cli-session"',
        '    }',
        "  }'",
      ].join('\n'),
    [sessionDocsApiBaseUrl]
  );

  const { recordingState, startRecording, stopRecording, setProcessing, setIdle } =
    useAudioRecorder();

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [pendingAttachment, setPendingAttachment] = useState<PendingAttachmentState | null>(null);
  const isPublicLayout = layout === 'public';
  const isRemotePublic =
    isPublicLayout ||
    (typeof window !== 'undefined' && Boolean((window as any).__PUBLIC_CHAT_MODE__ === true));
  const activeSessionId = sessionId ?? agentId;
  const layoutAgentId = currentSession?.agentId ?? agentId;

  useEffect(() => {
    if (!onSessionIdChange) {
      return;
    }
    onSessionIdChange(currentSession?.id ?? null);
  }, [currentSession?.id, onSessionIdChange]);

  // Performance monitoring
  usePerformanceMonitor('ChatDialog');
  const isDesktopLayout = layout === 'desktop';
  const inlineMode = isPublicLayout || Boolean(props.inlineModeOverride);
  const [exampleCarouselVariant, setExampleCarouselVariant] = useState<'default' | 'compact'>(
    'default'
  );
  const [isPublicCompactViewport, setIsPublicCompactViewport] = useState(false);

  const timelineItems = useMemo(
    () => buildTimelineItems(currentSession, Boolean(props.hideToolEvents)),
    [currentSession, props.hideToolEvents]
  );

  const derivedHistoryFromTools = useMemo(() => {
    const toolExecutions = currentSession?.toolExecutions ?? [];
    chatDialogDebugLog('[ChatDialog] derivedHistoryFromTools', {
      hasCurrentSession: !!currentSession,
      currentSessionKeys: currentSession ? Object.keys(currentSession) : [],
      hasToolExecutions: !!currentSession?.toolExecutions,
      toolExecutionsIsArray: Array.isArray(currentSession?.toolExecutions),
      toolExecutionsCount: toolExecutions.length,
      fileToolsCount: toolExecutions.filter(e => e?.toolName?.includes('file')).length,
    });
    return buildFileHistoryFromToolExecutions(toolExecutions);
  }, [currentSession?.toolExecutions]);

  const derivedHistoryFromTimeline = useMemo(
    () => buildFileHistoryFromTimeline(timelineItems),
    [timelineItems]
  );

  const derivedFileHistoryByPath = useMemo(() => {
    const merged: Record<string, FileStreamHistoryEntry[]> = { ...derivedHistoryFromTimeline };
    Object.entries(derivedHistoryFromTools).forEach(([path, entries]) => {
      merged[path] = mergeFileHistoryEntries(merged[path] ?? [], entries);
    });
    chatDialogDebugLog('[ChatDialog] derivedFileHistoryByPath', {
      fromTimeline: Object.keys(derivedHistoryFromTimeline).length,
      fromTools: Object.keys(derivedHistoryFromTools).length,
      merged: Object.keys(merged).length,
      paths: Object.keys(merged),
      mergedEntries: Object.entries(merged).map(([path, entries]) => ({
        path,
        count: entries.length,
        hasDiffs: entries.filter(e => e.diffText).length,
        entries: entries.map(e => ({
          summary: e.summary,
          hasDiff: !!e.diffText,
          diffLen: e.diffText?.length ?? 0,
        })),
      })),
    });
    return merged;
  }, [derivedHistoryFromTimeline, derivedHistoryFromTools]);

  const latestAssistantMessage = useMemo(
    () => getLatestAssistantMessage(timelineItems),
    [timelineItems]
  );

  const exampleChipsVisible = useMemo(() => {
    if (loading) {
      return false;
    }
    if (streamingOutput && streamingOutput.length > 0) {
      return false;
    }
    return timelineItems.length === 0;
  }, [loading, streamingOutput, timelineItems.length]);

  const [collapsedMessages, setCollapsedMessages] = useState<Record<string, boolean>>({});
  const [expandedTools, setExpandedTools] = useState<Set<number>>(new Set());
  const [expandedArgs, setExpandedArgs] = useState<Set<number>>(new Set());
  const [activeStreamCard, setActiveStreamCard] = useState<SessionScreenCard | null>(null);
  const [minimizedStreamIds, setMinimizedStreamIds] = useState<Set<string>>(() => new Set());
  const [layoutHydrated, setLayoutHydrated] = useState(false);
  const pendingExpandedStreamRef = useRef<string | null>(null);
  const lastPersistedLayoutRef = useRef<string>('');

  useEffect(() => {
    let disposed = false;
    setLayoutHydrated(false);
    lastPersistedLayoutRef.current = '';
    if (!sessionId || !layoutAgentId) {
      setMinimizedStreamIds(new Set());
      pendingExpandedStreamRef.current = null;
      return;
    }

    const hydrate = async () => {
      const stored = await fetchStreamLayoutState(layoutAgentId, sessionId);
      if (disposed) {
        return;
      }
      setMinimizedStreamIds(new Set(stored?.minimized ?? []));
      pendingExpandedStreamRef.current = stored?.expanded ?? null;
      setLayoutHydrated(true);
    };

    hydrate().catch(error => {
      console.warn('[ChatDialog] Failed to hydrate stream layout state:', error);
      if (!disposed) {
        setLayoutHydrated(true);
      }
    });

    return () => {
      disposed = true;
    };
  }, [sessionId, layoutAgentId]);
  const [isToolDialogOpen, setIsToolDialogOpen] = useState(false);
  const timelineContainerRef = useRef<HTMLDivElement | null>(null);
  const clearPendingAttachment = useCallback(() => {
    setPendingAttachment(prev => {
      if (prev?.previewUrl) {
        URL.revokeObjectURL(prev.previewUrl);
      }
      return null;
    });
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  }, []);
  const pendingAttachmentSummary = useMemo(() => {
    if (!pendingAttachment) {
      return null;
    }
    const rawName =
      typeof pendingAttachment.file.name === 'string' ? pendingAttachment.file.name.trim() : '';
    const name = rawName.length > 0 ? rawName : 'attachment';
    const sizeLabel =
      Number.isFinite(pendingAttachment.file.size) && pendingAttachment.file.size > 0
        ? formatFileSize(pendingAttachment.file.size)
        : null;
    return { name, sizeLabel };
  }, [pendingAttachment]);

  const readAttachmentAsBase64 = useCallback((file: File): Promise<string> => {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('Failed to read attachment'));
      reader.onload = () => {
        const { result } = reader;
        if (typeof result === 'string') {
          const commaIndex = result.indexOf(',');
          const base64 = commaIndex >= 0 ? result.slice(commaIndex + 1) : result;
          resolve(base64);
          return;
        }
        reject(new Error('Unsupported attachment encoding'));
      };
      reader.readAsDataURL(file);
    });
  }, []);

  useEffect(() => {
    if (isPublicLayout) {
      setCollapsedMessages({});
      return;
    }
    if (!currentSession?.messages) {
      setCollapsedMessages({});
      return;
    }
    setCollapsedMessages(prev => {
      const next: Record<string, boolean> = {};
      currentSession.messages.forEach((message, idx) => {
        if (message.role === 'system') {
          return;
        }
        const timestamp =
          message.timestamp instanceof Date
            ? message.timestamp.toISOString()
            : String(message.timestamp);
        const key = `${timestamp}-${idx}`;
        const isAssistant = message.role === 'assistant';
        const { text: displayContent } =
          typeof message.content === 'string'
            ? stripPrependedSystemPrompt(message.content)
            : { text: '' };
        let shouldCollapse = isAssistant && displayContent.length > 400;
        if (latestAssistantMessage && message === latestAssistantMessage) {
          shouldCollapse = false;
        }
        if (!shouldCollapse) {
          next[key] = false;
        } else if (Object.prototype.hasOwnProperty.call(prev, key)) {
          next[key] = prev[key];
        } else {
          next[key] = true;
        }
      });
      return next;
    });
  }, [currentSession?.messages, latestAssistantMessage, isPublicLayout]);

  const computeExampleVariant = useCallback(() => {
    if (typeof window === 'undefined') {
      return;
    }

    const rect = timelineContainerRef.current?.getBoundingClientRect();
    const containerHeight = rect?.height ?? window.innerHeight;
    const viewportHeight = window.innerHeight;
    const minContainerHeight = 450;
    const minViewportHeight = 650;
    const compactByContainer = containerHeight <= minContainerHeight;
    const compactByViewport = viewportHeight <= minViewportHeight;
    const shouldCompact = false; //compactByContainer || compactByViewport;

    setExampleCarouselVariant(prev => {
      const next = shouldCompact ? 'compact' : 'default';
      return prev === next ? prev : next;
    });

    setIsPublicCompactViewport(layout === 'public' && window.innerWidth <= 1024);
  }, [layout]);

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }

    const handleResize = () => {
      computeExampleVariant();
    };

    computeExampleVariant();
    window.addEventListener('resize', handleResize);

    const node = timelineContainerRef.current;
    const ResizeObserverCtor =
      typeof window !== 'undefined' && 'ResizeObserver' in window
        ? (window.ResizeObserver as typeof ResizeObserver)
        : null;
    let observer: ResizeObserver | null = null;

    if (node && ResizeObserverCtor) {
      observer = new ResizeObserverCtor(() => {
        computeExampleVariant();
      });
      observer.observe(node);
    }

    return () => {
      window.removeEventListener('resize', handleResize);
      if (observer) {
        observer.disconnect();
      }
    };
  }, [computeExampleVariant, timelineItems.length]);

  const formatTimestamp = useCallback((date: Date | string) => DEFAULT_FORMAT_TIMESTAMP(date), []);

  // Rotate through example phrases every 3 seconds
  const validExamplePhrases = useMemo(
    () => examplePhrases.filter(item => item && item.trim().length > 0),
    [examplePhrases]
  );
  const currentExamplePhrase = useIntervalRotation(validExamplePhrases, 8000);

  const placeholder = useMemo(() => {
    if (messagePlaceholder) {
      return messagePlaceholder;
    }
    if (currentExamplePhrase) {
      return `${currentExamplePhrase.trim()}`;
    }
    return 'Ask a follow-up question…';
  }, [currentExamplePhrase, messagePlaceholder]);

  const providerLabel = useMemo(() => {
    const raw = currentSession?.metadata?.provider || provider;
    if (!raw) return null;
    const normalized = typeof raw === 'string' ? normalizeProviderInput(raw) : raw;
    return providerDisplayLabel(normalized);
  }, [currentSession?.metadata?.provider, provider]);

  const modelLabel = useMemo(() => {
    const raw = currentSession?.metadata?.model;
    if (!raw) return null;
    return raw;
  }, [currentSession?.metadata?.model]);

  const sessionConfigSummary = useMemo(() => {
    const providerValue = providerLabel ?? provider ?? 'unknown';
    const modelValue = modelLabel ?? currentSession?.metadata?.model ?? 'Not recorded';
    const agentVersionValue =
      currentSession?.metadata?.agentVersion ?? agent?.version ?? 'Not recorded';
    const agentNameValue = agent?.name ?? currentSession?.agentName ?? agentId;
    return {
      provider: providerValue,
      model: modelValue,
      agentVersion: agentVersionValue,
      agentName: agentNameValue,
    };
  }, [
    agent?.name,
    agent?.version,
    agentId,
    currentSession?.agentName,
    currentSession?.metadata?.agentVersion,
    currentSession?.metadata?.model,
    modelLabel,
    provider,
    providerLabel,
  ]);

  const toolNames = useMemo(
    () => collectToolNames(currentSession?.toolExecutions),
    [currentSession?.toolExecutions]
  );

  const resolvedAgentName = useMemo(
    () => agent?.name ?? currentSession?.agentName ?? agentId,
    [agent?.name, currentSession?.agentName, agentId]
  );

  const resolvedAgentDescription = useMemo(() => {
    const first =
      typeof agent?.shortDescription === 'string' && agent.shortDescription.trim()
        ? agent.shortDescription.trim()
        : null;
    if (first) return first;
    const fallback =
      typeof agent?.description === 'string' && agent.description.trim()
        ? agent.description.trim()
        : null;
    return fallback;
  }, [agent?.description, agent?.shortDescription]);

  const sessionForTimeline = useMemo(
    () =>
      currentSession ??
      createPlaceholderSession({
        agentId,
        agentName: resolvedAgentName,
        provider,
      }),
    [agentId, currentSession, provider, resolvedAgentName]
  );

  const agentVersion = useMemo(() => {
    if (agent?.version != null) return agent.version;
    if (typeof currentSession?.metadata?.agentVersion === 'number') {
      return currentSession.metadata.agentVersion;
    }
    return null;
  }, [agent?.version, currentSession?.metadata?.agentVersion]);

  const metadataTooltip = useMemo(() => {
    const segments: string[] = [];
    if (providerLabel) {
      segments.push(`Provider: ${providerLabel}`);
    }
    if (modelLabel) {
      segments.push(`Model: ${modelLabel}`);
    }
    if (typeof agentVersion === 'number') {
      segments.push(`Version: v${agentVersion}`);
    }
    if (toolNames.length > 0) {
      segments.push(`Tools:\n${toolNames.map(name => `• ${name}`).join('\n')}`);
    }
    return segments.length > 0 ? segments.join('\n\n') : null;
  }, [agentVersion, modelLabel, providerLabel, toolNames]);

  const latestFollowUp = useMemo(() => {
    let latest: { suggestions: string[]; timestamp: number } | null = null;

    for (const item of timelineItems) {
      if (item.type !== 'message') {
        continue;
      }
      if (!item.data || item.data.role !== 'assistant') {
        continue;
      }
      const tools = Array.isArray(item.data.tools)
        ? (item.data.tools as ToolExecutionRecord[])
        : [];
      for (const tool of tools) {
        if (!tool) {
          continue;
        }
        const collected = collectFollowUpSuggestions(tool);
        if (!collected) {
          continue;
        }
        const baseTimestamp =
          collected.timestamp ?? toTimestamp(tool.timestamp) ?? toTimestamp(item.timestamp) ?? 0;
        if (!latest || baseTimestamp > latest.timestamp) {
          latest = {
            suggestions: collected.suggestions,
            timestamp: baseTimestamp,
          };
        }
      }
    }

    if (!latest) {
      return null;
    }

    const latestTimestamp = latest.timestamp;
    const userMessages = sessionForTimeline?.messages ?? [];
    const userResponded = userMessages.some(message => {
      if (message.role !== 'user') {
        return false;
      }
      const messageTimestamp = toTimestamp(message.timestamp);
      return messageTimestamp !== null && messageTimestamp > latestTimestamp;
    });

    if (userResponded) {
      return null;
    }

    return latest;
  }, [sessionForTimeline, timelineItems]);

  const followUpSuggestions = latestFollowUp?.suggestions ?? [];

  const handleFollowUpSuggestionClick = useCallback(
    (suggestion: string) => {
      // Use handleExamplePhraseClick which auto-submits the message
      handleExamplePhraseClick(suggestion);
    },
    [handleExamplePhraseClick]
  );

  const handlePublish = useCallback(async () => {
    if (!currentSession?.agentId && !agentId) {
      showError('Unable to load agent details for publishing.');
      return;
    }
    setPublishLoading(true);
    try {
      const config = await api.call<AgentConfig>({
        method: 'GET',
        path: `/agents/${currentSession?.agentId ?? agentId}`,
      });
      setPublishAgentConfig(config);
      setPublishDialogOpen(true);
    } catch (error) {
      console.error('❌ Failed to open publish dialog', error);
      showError('Unable to open publish dialog. Please try again.');
    } finally {
      setPublishLoading(false);
    }
  }, [agentId, currentSession?.agentId, showError]);

  const handleCloseResources = useCallback(async () => {
    const targetSessionId = currentSession?.id ?? sessionId ?? null;
    if (!targetSessionId) {
      showError('Session has not started yet.');
      return;
    }

    try {
      setCloseResourcesLoading(true);
      await abortStreaming();

      const agentIdentifier = currentSession?.agentId ?? agent?.id ?? agentId;
      const cancelStreamPromises =
        liveStreams?.map(stream => {
          if (!stream?.streamId) {
            return null;
          }
          const encodedStreamId = encodeURIComponent(stream.streamId);
          const agentQuery = agentIdentifier
            ? `?agentId=${encodeURIComponent(agentIdentifier)}`
            : '';
          return api
            .call({
              method: 'POST',
              path: `/provider-invocations/streams/${encodedStreamId}/cancel${agentQuery}`,
            })
            .catch(error => {
              console.warn(`⚠️ Failed to cancel stream ${stream.streamId}:`, error);
            });
        }) ?? [];
      await Promise.all(cancelStreamPromises.filter(Boolean));

      // Proactively close browser and terminal resources for this session only
      const closeReason =
        'User requested to close session resources from chat header (session-scoped cleanup)';
      const closeTasks: Promise<unknown>[] = [];

      closeTasks.push(
        api
          .call({
            method: 'POST',
            path: '/agents/root-agent/tools/execute',
            body: {
              params: {
                name: 'p1_browser_close_browser',
                arguments: {
                  closeAll: true,
                  sessionId: targetSessionId,
                  x_aglit_ai_tool_reason: closeReason,
                },
              },
            },
          })
          .catch(error => {
            console.warn('⚠️ Failed to close browser resources:', error);
          })
      );

      closeTasks.push(
        api
          .call({
            method: 'POST',
            path: '/agents/root-agent/tools/execute',
            body: {
              params: {
                name: 'p1_terminal_close_terminal',
                arguments: {
                  close_all_for_session: true,
                  session_id: targetSessionId,
                  x_aglit_ai_tool_reason: closeReason,
                },
              },
            },
          })
          .catch(error => {
            console.warn('⚠️ Failed to close terminal resources:', error);
          })
      );

      await Promise.all(closeTasks);
    } catch (error) {
      console.error('❌ Failed to close session resources:', error);
      showError('Failed to close session resources.');
    } finally {
      setCloseResourcesLoading(false);
    }
  }, [
    abortStreaming,
    currentSession?.agentId,
    currentSession?.id,
    liveStreams,
    agent?.id,
    agentId,
    sessionId,
    showError,
  ]);

  const handleRenameChat = useCallback(async () => {
    const targetSessionId = currentSession?.id ?? sessionId ?? null;
    const trimmedTitle = renameValue.trim();

    if (!targetSessionId) {
      showError('Session has not started yet.');
      return;
    }

    if (!trimmedTitle) {
      showError('Please enter a chat name.');
      return;
    }

    try {
      setRenameSubmitting(true);
      const encodedSessionId = encodeURIComponent(targetSessionId);
      const encodedAgentId = encodeURIComponent(agentId);
      await api.call<{ success: boolean; title?: string }>({
        method: 'PATCH',
        path: `/sessions/${encodedSessionId}/title?agentId=${encodedAgentId}`,
        body: { title: trimmedTitle },
      });
      await reconnectSession();
      await refreshSessionHistory(undefined, agentId).catch(() => {});
      setRenameDialogOpen(false);
    } catch (error) {
      console.error('❌ Failed to rename chat:', error);
      showError('Failed to rename chat.');
    } finally {
      setRenameSubmitting(false);
    }
  }, [
    agentId,
    currentSession?.id,
    refreshSessionHistory,
    reconnectSession,
    renameValue,
    sessionId,
    showError,
  ]);

  const handleDeleteChat = useCallback(async () => {
    const targetSessionId = currentSession?.id ?? sessionId ?? null;
    if (!targetSessionId) {
      showError('Session has not started yet.');
      return;
    }

    try {
      setDeleteSubmitting(true);
      await abortStreaming();
      const encodedSessionId = encodeURIComponent(targetSessionId);
      const encodedAgentId = encodeURIComponent(agentId);
      await api.call<{ success: boolean }>({
        method: 'DELETE',
        path: `/sessions/${encodedSessionId}?agentId=${encodedAgentId}`,
      });
      await refreshSessionHistory(undefined, agentId).catch(() => {});
      setDeleteDialogOpen(false);
      resetAndClose();
    } catch (error) {
      console.error('❌ Failed to delete chat:', error);
      showError('Failed to delete chat.');
    } finally {
      setDeleteSubmitting(false);
    }
  }, [
    abortStreaming,
    agentId,
    currentSession?.id,
    refreshSessionHistory,
    resetAndClose,
    sessionId,
    showError,
  ]);

  const exportPayload = useMemo(() => {
    if (!currentSession) {
      return null;
    }

    const sanitizedMessages =
      currentSession.messages?.filter(message => message.role !== 'system') ?? [];

    const exportSession: SessionConversation = {
      ...currentSession,
      messages: sanitizedMessages,
    };

    return {
      exportedAt: new Date().toISOString(),
      provider: providerLabel ?? provider,
      model: modelLabel ?? currentSession.metadata?.model ?? 'default',
      session: exportSession,
    };
  }, [currentSession, providerLabel, provider, modelLabel]);

  const exportJson = useMemo(
    () => (exportPayload ? JSON.stringify(exportPayload, null, 2) : null),
    [exportPayload]
  );

  const handleDownloadExport = useCallback(() => {
    if (!exportJson || !currentSession) {
      return;
    }
    try {
      const blob = new Blob([exportJson], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `session-${currentSession.id}.json`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
    } catch (error) {
      console.error('❌ Failed to download session export:', error);
      setCopyStatus('error');
      setTimeout(() => setCopyStatus('idle'), 2000);
    }
  }, [exportJson, currentSession]);

  const handleCopyExport = useCallback(async () => {
    if (!sessionId) {
      return;
    }
    try {
      await navigator.clipboard.writeText(sessionId);
      setCopyStatus('copied');
      setTimeout(() => setCopyStatus('idle'), 2000);
    } catch (error) {
      console.error('❌ Failed to copy session ID:', error);
      setCopyStatus('error');
      setTimeout(() => setCopyStatus('idle'), 2000);
    }
  }, [sessionId]);

  const handleToggleMessageCollapsed = useCallback((key: string) => {
    setCollapsedMessages(prev => ({ ...prev, [key]: !prev[key] }));
  }, []);

  const handleToggleToolExpanded = useCallback((index: number) => {
    setExpandedTools(prev => {
      const next = new Set(prev);
      if (next.has(index)) {
        next.delete(index);
      } else {
        next.add(index);
      }
      return next;
    });
  }, []);

  const handleToggleArgsExpanded = useCallback((index: number) => {
    setExpandedArgs(prev => {
      const next = new Set(prev);
      if (next.has(index)) {
        next.delete(index);
      } else {
        next.add(index);
      }
      return next;
    });
  }, []);

  const hasStreamingOutput = useMemo(() => {
    if (!streamingOutput) {
      return false;
    }
    const pendingMessages = Array.isArray((streamingOutput as any).messages)
      ? (streamingOutput as any).messages.filter((entry: any) => entry?.role === 'assistant')
      : [];
    const pendingTools = Array.isArray((streamingOutput as any).toolExecutions)
      ? (streamingOutput as any).toolExecutions
      : [];
    return pendingMessages.length > 0 || pendingTools.length > 0;
  }, [streamingOutput]);

  useEffect(() => {
    if (!timelineContainerRef.current) {
      return;
    }

    const container = timelineContainerRef.current;
    const { scrollTop, scrollHeight, clientHeight } = container;
    const atBottom = scrollTop >= scrollHeight - clientHeight - 12;

    if (hasStreamingOutput || loading) {
      const behavior = atBottom ? 'smooth' : 'auto';
      container.scrollTo({
        top: container.scrollHeight,
        behavior,
      });
      return;
    }

    if (!atBottom) {
      return;
    }

    container.scrollTop = container.scrollHeight;
  }, [timelineItems, hasStreamingOutput, loading]);

  const handleSend = useCallback(async () => {
    if (!canSend) {
      return;
    }

    let attachmentPayload: AttachmentPayload | null = null;

    if (pendingAttachment) {
      try {
        const base64 = await readAttachmentAsBase64(pendingAttachment.file);
        const name =
          (pendingAttachment.file.name && pendingAttachment.file.name.trim()) ||
          pendingAttachmentSummary?.name ||
          'attachment';
        const mimeType =
          (pendingAttachment.file.type && pendingAttachment.file.type.trim()) ||
          'application/octet-stream';
        attachmentPayload = {
          name,
          mimeType,
          size: pendingAttachment.file.size,
          base64,
          localUri: pendingAttachment.previewUrl ?? undefined,
        };
      } catch (error) {
        console.error('❌ [ChatDialog] Failed to read attachment:', error);
        showError('Failed to prepare attachment. Please try attaching the file again.');
        return;
      }
    }

    await handleSendMessage(attachmentPayload ? { attachment: attachmentPayload } : undefined);
    clearPendingAttachment();
  }, [
    canSend,
    handleSendMessage,
    clearPendingAttachment,
    pendingAttachment,
    pendingAttachmentSummary,
    readAttachmentAsBase64,
    showError,
  ]);

  const handleQueue = useCallback(async () => {
    await handleQueueMessage();
  }, [handleQueueMessage]);

  const queueDisabled = queueing || message.trim().length === 0;

  const handleAttachmentClick = useCallback(() => {
    fileInputRef.current?.click();
  }, []);

  const handleFileSelect = useCallback(
    (event: React.ChangeEvent<HTMLInputElement>) => {
      const files = event.target.files;
      if (!files || files.length === 0) {
        return;
      }
      const file = files[0];
      if (file.size > MAX_ATTACHMENT_BYTES) {
        showError(`Attachments must be smaller than ${formatFileSize(MAX_ATTACHMENT_BYTES)}.`);
        event.target.value = '';
        setPendingAttachment(null);
        return;
      }
      setPendingAttachment(prev => {
        if (prev?.previewUrl) {
          URL.revokeObjectURL(prev.previewUrl);
        }
        const previewUrl = URL.createObjectURL(file);
        return { file, previewUrl };
      });
      if (ENABLE_SESSION_DEBUG_LOGS) {
        sessionDebugLog('📎 Selected file (attachment stub):', file.name, file.type, file.size);
      }
      event.target.value = '';
    },
    [showError]
  );

  const handleMicrophoneClick = useCallback(async () => {
    if (recordingState === 'idle') {
      try {
        await startRecording();
      } catch (error) {
        console.error('❌ Failed to start recording:', error);
        alert(`Failed to start recording: ${error}`);
      }
      return;
    }

    if (recordingState === 'recording') {
      try {
        const audioBlob = await stopRecording();
        if (!audioBlob) {
          alert('No audio recorded');
          setIdle();
          return;
        }
        setProcessing();
        const formData = new FormData();
        formData.append('audio', audioBlob, 'recording.webm');
        const result = await api.call<{
          success: boolean;
          transcription?: { text: string };
          error?: string;
        }>({
          method: 'POST',
          path: '/sessions/speech-to-text',
          body: formData,
          isFormData: true,
        });
        if (result.success && result.transcription) {
          const transcribedText = result.transcription.text;
          setMessage(prev => {
            const trimmed = prev.trim();
            return trimmed ? `${trimmed} ${transcribedText}` : transcribedText;
          });
        } else {
          alert(`Transcription failed: ${result.error || 'Unknown error'}`);
        }
      } catch (error) {
        console.error('❌ Failed to process recording:', error);
        alert(`Failed to process recording: ${error}`);
      } finally {
        setIdle();
      }
    }
  }, [recordingState, startRecording, stopRecording, setProcessing, setIdle, setMessage]);

  useEffect(() => {
    if (!isOpen) {
      setExportDialogOpen(false);
      setCopyStatus('idle');
    }
  }, [isOpen]);

  const findDerivedHistoryForPath = useCallback(
    (filePath: string | null | undefined): FileStreamHistoryEntry[] | undefined => {
      const normalized = normalizeFilePathKey(filePath);
      if (!normalized) {
        return undefined;
      }

      const direct = derivedFileHistoryByPath[normalized];
      if (direct && direct.length > 0) {
        return direct;
      }

      let bestMatch: FileStreamHistoryEntry[] | undefined;
      let bestScore = 0;
      const filename = normalized.split('/').pop();

      Object.entries(derivedFileHistoryByPath).forEach(([key, entries]) => {
        if (!entries || entries.length === 0) {
          return;
        }
        const normalizedKey = normalizeFilePathKey(key);
        if (!normalizedKey) {
          return;
        }
        if (normalized.endsWith(normalizedKey) || normalizedKey.endsWith(normalized)) {
          const score = Math.max(normalized.length, normalizedKey.length);
          if (score > bestScore) {
            bestScore = score;
            bestMatch = entries;
          }
          return;
        }
        if (filename && (normalizedKey.endsWith(`/${filename}`) || normalizedKey === filename)) {
          const score = filename.length;
          if (score > bestScore) {
            bestScore = score;
            bestMatch = entries;
          }
        }
      });

      return bestMatch;
    },
    [derivedFileHistoryByPath]
  );

  const streamCards = useMemo(() => {
    chatDialogStreamLog('[ChatDialog] Building streamCards', {
      liveStreamsCount: liveStreams.length,
      liveStreamTypes: liveStreams.map(s => ({ id: s.streamId, streamType: s.streamType })),
    });
    const cards = liveStreams
      .map(mapLiveStreamEntryToScreenCard)
      .filter((card): card is SessionScreenCard => Boolean(card))
      .map(card => {
        chatDialogStreamLog('[ChatDialog] Processing card', {
          streamId: card.streamId,
          kind: card.kind,
          isFileCard: card.kind === 'file',
        });
        if (card.kind !== 'file') {
          return card;
        }
        const filePath = getCardFilePath(card);
        chatDialogStreamLog('[ChatDialog] Processing file card', {
          streamId: card.streamId,
          cardFilePath: filePath,
          hasCardFileHistory: !!card.fileHistory,
          cardFileHistoryLength: card.fileHistory?.length ?? 0,
        });
        if (!filePath) {
          chatDialogStreamLog('[ChatDialog] No file path for card', {
            streamId: card.streamId,
          });
          return card;
        }
        const derivedHistory = findDerivedHistoryForPath(filePath);
        chatDialogStreamLog('[ChatDialog] Derived history for path', {
          filePath,
          derivedHistoryLength: derivedHistory?.length ?? 0,
          hasDiffs: derivedHistory?.filter(e => e.diffText).length ?? 0,
        });
        if (!derivedHistory || derivedHistory.length === 0) {
          return card;
        }
        const mergedHistory = mergeFileHistoryEntries(card.fileHistory ?? [], derivedHistory);
        chatDialogStreamLog('[ChatDialog] Merged history', {
          streamId: card.streamId,
          beforeLength: card.fileHistory?.length ?? 0,
          derivedLength: derivedHistory.length,
          afterLength: mergedHistory.length,
          mergedHasDiffs: mergedHistory.filter(e => e.diffText).length,
        });
        if (fileHistoryListsEqual(card.fileHistory ?? null, mergedHistory)) {
          return card;
        }
        return {
          ...card,
          fileHistory: mergedHistory,
        };
      });
    chatDialogStreamLog('[ChatDialog] streamCards after mapping', {
      sourceCount: liveStreams.length,
      cardCount: cards.length,
      streamIds: cards.map(card => card.streamId),
    });
    return cards;
  }, [derivedFileHistoryByPath, findDerivedHistoryForPath, liveStreams]);

  const orderedStreamCards = useMemo(() => {
    // Sort by most recent tool annotation; fall back to general recency if no annotations exist
    const sorted = [...streamCards].sort((a, b) => {
      const aTime = resolveStreamAnnotationRecency(a);
      const bTime = resolveStreamAnnotationRecency(b);
      return bTime - aTime;
    });
    return sorted;
  }, [streamCards]);

  const deferredOrderedStreamCards = useDeferredValue(orderedStreamCards);

  useEffect(() => {
    const pendingStreamId = pendingExpandedStreamRef.current;
    if (!pendingStreamId) {
      return;
    }
    const match = orderedStreamCards.find(card => card.streamId === pendingStreamId);
    if (match) {
      chatDialogStreamLog('[ChatDialog] Setting activeStreamCard', {
        streamId: match.streamId,
        hasFileHistory: !!match.fileHistory,
        fileHistoryLength: match.fileHistory?.length ?? 0,
        fileHistoryIds: match.fileHistory?.map(e => e.id) ?? [],
        fileHistoryWithDiffs: match.fileHistory?.filter(e => e.diffText).length ?? 0,
      });
      setActiveStreamCard(match);
      pendingExpandedStreamRef.current = null;
    }
  }, [orderedStreamCards, setActiveStreamCard]);

  const expandedStreamId = useMemo(() => activeStreamCard?.streamId ?? null, [activeStreamCard]);

  const visibleStreamCards = useMemo(() => {
    const cards = deferredOrderedStreamCards.filter(card => {
      const streamId = card.streamId;
      if (!streamId) {
        return false;
      }
      return !minimizedStreamIds.has(streamId);
    });
    chatDialogStreamLog('[ChatDialog] visibleStreamCards', {
      total: orderedStreamCards.length,
      visible: cards.length,
      minimizedIds: Array.from(minimizedStreamIds.values()),
      expandedStreamId,
    });
    return cards;
  }, [deferredOrderedStreamCards, minimizedStreamIds, expandedStreamId]);

  const minimizedStreamCards = useMemo(
    () =>
      deferredOrderedStreamCards.filter(card => {
        const streamId = card.streamId;
        return streamId ? minimizedStreamIds.has(streamId) : false;
      }),
    [deferredOrderedStreamCards, minimizedStreamIds]
  );

  const readyStreamCards = useMemo(() => {
    const cards = visibleStreamCards.filter(isStreamCardReady);
    chatDialogStreamLog('[ChatDialog] readyStreamCards', {
      visible: visibleStreamCards.length,
      ready: cards.length,
    });
    return cards;
  }, [visibleStreamCards]);

  useEffect(() => {
    if (!layoutHydrated || !sessionId || !layoutAgentId) {
      return;
    }
    const minimizedIds = Array.from(minimizedStreamIds.values());
    const payload: StoredStreamLayoutState = {
      minimized: minimizedIds.length > 0 ? minimizedIds : undefined,
      expanded: activeStreamCard?.streamId ?? null,
    };
    const serialized = JSON.stringify({
      minimized: payload.minimized ?? [],
      expanded: payload.expanded ?? null,
    });
    if (lastPersistedLayoutRef.current === serialized) {
      return;
    }
    lastPersistedLayoutRef.current = serialized;
    void persistStreamLayoutState(layoutAgentId, sessionId, payload);
  }, [layoutHydrated, sessionId, layoutAgentId, minimizedStreamIds, activeStreamCard?.streamId]);

  const pendingStreamCards = useMemo(
    () => visibleStreamCards.filter(card => !isStreamCardReady(card)),
    [visibleStreamCards]
  );

  const dockStreamsAvailable = readyStreamCards.length > 0;
  if (!dockStreamsAvailable) {
    chatDialogStreamLog('[ChatDialog] Dock hidden – no ready streams', {
      readyCount: readyStreamCards.length,
      visibleCount: visibleStreamCards.length,
    });
  }
  const hasMinimizedStreams = minimizedStreamCards.length > 0;

  // Use zustand store's isBackendSessionActive as the primary source of truth for stop button.
  // This aligns with how RecentConversationsPanel determines session state.
  // The zustand store is updated immediately when session_stop events arrive.
  // Also include `loading` as a fallback for when the session hasn't been registered in the
  // zustand store yet (e.g., at the very start of a new session before SSE events arrive).
  const stopAvailable = isBackendSessionActive || loading;

  // Log sidebar visibility changes
  useEffect(() => {
    if (!ENABLE_SESSION_DEBUG_LOGS) {
      return;
    }
    sessionDebugLog(() => [
      '[ChatDialog] Stream dock visibility changed:',
      {
        sessionId: activeSessionId,
        totalStreams: streamCards.length,
        visibleStreams: visibleStreamCards.length,
        minimizedStreams: minimizedStreamCards.length,
        dockStreamsAvailable,
        streamCards: streamCards.map(c => ({
          id: c.id,
          streamId: c.streamId,
          kind: c.kind,
          status: c.status,
        })),
      },
    ]);
  }, [
    activeSessionId,
    streamCards.length,
    visibleStreamCards.length,
    minimizedStreamCards.length,
    dockStreamsAvailable,
  ]);

  // Detect if dialog width is too small for side dock - show at top instead
  const [isCompactDialog, setIsCompactDialog] = useState(false);
  useEffect(() => {
    const checkSize = () => {
      const compact = window.innerWidth <= 1024;
      setIsCompactDialog(compact);
    };
    checkSize();
    window.addEventListener('resize', checkSize);
    return () => window.removeEventListener('resize', checkSize);
  }, []);

  const [isWidePublicLayout, setIsWidePublicLayout] = useState(false);
  useEffect(() => {
    const checkWidth = () => {
      setIsWidePublicLayout(window.innerWidth >= 1280);
    };

    checkWidth();
    window.addEventListener('resize', checkWidth);
    return () => window.removeEventListener('resize', checkWidth);
  }, []);

  const showInlineDock = dockStreamsAvailable && !isToolDialogOpen;
  const showSideDock =
    showInlineDock &&
    !isCompactDialog &&
    (isDesktopLayout || (isPublicLayout && isWidePublicLayout));
  const showDesktopFloatingDock = showSideDock && isDesktopLayout;
  const showPublicFloatingDock = showSideDock && isPublicLayout;
  const showTopLiveStreamDock = showInlineLiveStreamDock && showInlineDock && !showSideDock;

  const sendDisabled = !canSend;

  const handleOpenLiveStream = useCallback((card: SessionScreenCard) => {
    const streamId = card.streamId;
    if (!streamId) {
      console.warn('[ChatDialog] Attempted to open stream without streamId', { card });
      return;
    }
    setActiveStreamCard(card);
    setMinimizedStreamIds(prev => {
      if (!prev.has(streamId)) {
        return prev;
      }
      const next = new Set(prev);
      next.delete(streamId);
      return next;
    });
  }, []);

  const handleCloseLiveStream = useCallback(() => {
    setActiveStreamCard(null);
  }, []);

  const handleMinimizeStream = useCallback((streamId: string) => {
    setActiveStreamCard(prev => {
      if (!prev) {
        return prev;
      }
      const prevStreamId = prev.streamId;
      if (!prevStreamId) {
        return null;
      }
      return prevStreamId === streamId ? null : prev;
    });
    setMinimizedStreamIds(prev => {
      if (!prev.has(streamId)) {
        return prev;
      }
      const next = new Set(prev);
      next.delete(streamId);
      return next;
    });
  }, []);

  const handleCloseStream = useCallback((streamId: string) => {
    setActiveStreamCard(prev => {
      if (!prev) {
        return prev;
      }
      const prevStreamId = prev.streamId;
      if (!prevStreamId) {
        return null;
      }
      return prevStreamId === streamId ? null : prev;
    });
    setMinimizedStreamIds(prev => {
      if (prev.has(streamId)) {
        return prev;
      }
      const next = new Set(prev);
      next.add(streamId);
      return next;
    });
  }, []);

  const handleRestoreStream = useCallback((streamId: string) => {
    setMinimizedStreamIds(prev => {
      const next = new Set(prev);
      next.delete(streamId);
      return next;
    });
  }, []);

  useEffect(() => {
    if (!activeStreamCard) {
      return;
    }
    const updated = liveStreams.find(stream => stream.streamId === activeStreamCard.streamId);
    if (!updated) {
      if (liveStreams.length === 0) {
        setActiveStreamCard(null);
      }
      return;
    }

    // Use the card from orderedStreamCards (which has merged fileHistory) instead of creating a fresh one
    const cardWithMergedHistory = orderedStreamCards.find(
      card => card.streamId === activeStreamCard.streamId
    );

    const updatedCard = cardWithMergedHistory || mapLiveStreamEntryToScreenCard(updated);
    if (!updatedCard) {
      // Keep the activeStreamCard even if mapping fails
      return;
    }

    const fileHistoryChanged = !fileHistoryListsEqual(
      activeStreamCard.fileHistory,
      updatedCard.fileHistory
    );
    const shouldUpdate =
      activeStreamCard.lastUpdatedAt !== updatedCard.lastUpdatedAt ||
      activeStreamCard.status !== updatedCard.status ||
      activeStreamCard.isLive !== updatedCard.isLive ||
      fileHistoryChanged;

    if (shouldUpdate) {
      chatDialogStreamLog('[ChatDialog] Updating activeStreamCard from useEffect', {
        streamId: updatedCard.streamId,
        usedMergedHistory: !!cardWithMergedHistory,
        hasFileHistory: !!updatedCard.fileHistory,
        fileHistoryLength: updatedCard.fileHistory?.length ?? 0,
        fileHistoryWithDiffs: updatedCard.fileHistory?.filter(e => e.diffText).length ?? 0,
      });
      setActiveStreamCard(updatedCard);
    }
  }, [activeStreamCard, liveStreams, orderedStreamCards]);

  const formatRelativeStreamTime = useCallback((value: number | Date) => {
    const date = typeof value === 'number' ? new Date(value) : value;
    if (Number.isNaN(date.getTime())) {
      return '';
    }
    const diffMs = Date.now() - date.getTime();
    if (diffMs < 45_000) {
      return 'just now';
    }
    if (diffMs < 3_600_000) {
      const minutes = Math.round(diffMs / 60_000);
      return `${minutes}m ago`;
    }
    if (diffMs < 86_400_000) {
      const hours = Math.round(diffMs / 3_600_000);
      return `${hours}h ago`;
    }
    const days = Math.round(diffMs / 86_400_000);
    return `${days}d ago`;
  }, []);

  const onExamplePhraseSelect = useCallback(
    (phrase: string) => {
      handleExamplePhraseClick(phrase);
    },
    [handleExamplePhraseClick]
  );

  const handleAgentClick = useCallback(() => {
    setCurrentView('agents');
    if (agent?.id) {
      window.dispatchEvent(
        new CustomEvent('chat-dialog:navigate-agent', { detail: { agentId: agent.id } })
      );
    }
  }, [agent?.id]); // setCurrentView is stable from Zustand and doesn't need to be in deps

  const isPublicChatMode = typeof window !== 'undefined' && (window as any).__PUBLIC_CHAT_MODE__;

  const topDock = showTopLiveStreamDock ? (
    <div className="px-1 pt-3 sm:px-3 sm:pt-4">
      <LiveStreamDock
        streams={readyStreamCards}
        placement="top"
        onOpenStream={handleOpenLiveStream}
        onMinimizeStream={handleMinimizeStream}
        onCloseStream={handleCloseStream}
        className="w-full"
        forceVisible
      />
    </div>
  ) : null;

  const mainPanelMaxHeightClass = isPublicLayout ? 'max-h-full' : 'max-h-[calc(100vh-96px)]';
  const chromeClasses = useCardChrome
    ? 'border border-slate-700/60 bg-slate-950/90 shadow-[0_35px_120px_rgba(14,84,143,0.45)]'
    : '';
  const mainPanelClasses = [
    'flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden',
    chromeClasses,
    mainPanelMaxHeightClass,
    containerClassName || '',
  ]
    .filter(Boolean)
    .join(' ')
    .trim();
  const effectiveSessionId = currentSession?.id ?? sessionId ?? null;
  const canUseSessionActions = Boolean(effectiveSessionId);
  const disableHeaderActions = closeResourcesLoading || renameSubmitting || deleteSubmitting;

  const mainPanel = (
    <div className={mainPanelClasses}>
      {!hideHeader ? (
        <ChatDialogHeader
          agent={agent}
          agentId={agentId}
          allowSessionActions={allowSessionActions}
          publishLoading={publishLoading}
          onPublish={handlePublish}
          onDocsClick={
            !isPublicLayout
              ? () => {
                  setDocsTab('overview');
                  setDocsDialogOpen(true);
                }
              : undefined
          }
          onAgentClick={allowAgentNavigation ? handleAgentClick : undefined}
          onDownload={exportJson && !isPublicChatMode ? () => setExportDialogOpen(true) : undefined}
          canDownload={Boolean(exportJson)}
          metadataTooltip={metadataTooltip}
          variant={headerVariant}
          onBack={isPublicLayout ? (onBack ?? undefined) : undefined}
          onCloseResources={
            canUseSessionActions && !disableHeaderActions ? handleCloseResources : undefined
          }
          onRenameChat={
            canUseSessionActions && !disableHeaderActions
              ? () => setRenameDialogOpen(true)
              : undefined
          }
          onDeleteChat={
            canUseSessionActions && !disableHeaderActions
              ? () => setDeleteDialogOpen(true)
              : undefined
          }
          onViewConfig={
            canUseSessionActions && !disableHeaderActions && !isRemotePublic
              ? () => setViewConfigDialogOpen(true)
              : undefined
          }
          chatTitle={sessionTitle}
          isRemotePublic={isRemotePublic}
        />
      ) : null}

      {isPublicLayout && errorBanner ? (
        <div className="px-3 pt-3 sm:px-4">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-400/40 bg-amber-500/10 px-4 py-3 text-sm text-amber-100 shadow-sm">
            <div className="flex-1 text-left">{errorBanner}</div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void reconnectSession()}
                className="inline-flex items-center gap-2 rounded-lg border border-amber-300/60 bg-transparent px-3 py-1.5 text-xs font-semibold text-amber-50 transition hover:bg-amber-400/20"
              >
                Reconnect
              </button>
              <button
                type="button"
                onClick={() => clearErrorBanner()}
                className="inline-flex items-center justify-center rounded-full border border-transparent bg-transparent px-2 py-1 text-xs text-amber-100/70 hover:text-amber-50"
                aria-label="Dismiss reconnect banner"
              >
                ✕
              </button>
            </div>
          </div>
        </div>
      ) : null}

      <div className="flex flex-1 min-h-0 flex-col">
        {topDock ? <div className="flex-none">{topDock}</div> : null}
        <div
          className={`flex flex-1 min-h-0 min-w-0 flex-col ${
            isPublicLayout ? 'px-1 pt-2 pb-4 sm:px-3 sm:pb-4' : 'px-1 pt-3 pb-3 sm:px-3 sm:pb-3'
          }`}
        >
          <div className="flex flex-1 min-h-0 flex-col gap-3">
            <div ref={timelineContainerRef} className="flex flex-1 min-h-0 w-full overflow-y-auto">
              <ChatTimeline
                items={timelineItems}
                session={sessionForTimeline}
                latestAssistantMessage={latestAssistantMessage}
                collapsedMessages={collapsedMessages}
                onToggleMessageCollapsed={handleToggleMessageCollapsed}
                expandedTools={expandedTools}
                expandedArgs={expandedArgs}
                onToggleToolExpanded={handleToggleToolExpanded}
                onToggleArgsExpanded={handleToggleArgsExpanded}
                pendingToolApproval={pendingToolApproval}
                onApproveTool={toolId => handleApproveTool(toolId)}
                onRejectTool={toolId => handleRejectTool(toolId)}
                approvingToolId={approvingToolId}
                formatTimestamp={formatTimestamp}
                isStreaming={loading}
                agentName={resolvedAgentName}
                agentShortDescription={resolvedAgentDescription}
                examplePhrases={examplePhrases}
                onExamplePhraseSelect={onExamplePhraseSelect}
                showExampleChipsInEmptyState={exampleChipsVisible}
                onToolDialogToggle={setIsToolDialogOpen}
                exampleCarouselVariant={exampleCarouselVariant}
                isDialogOpen={isOpen}
              />
            </div>

            {loading && !pendingToolApproval ? (
              <ThinkingStatusBanner agentName={resolvedAgentName ?? sessionForTimeline.agentName} />
            ) : null}
          </div>
        </div>
      </div>

      <footer
        className={`flex-none border-t border-slate-800/60 bg-slate-900/80 px-3 sm:px-4 ${
          isPublicLayout
            ? 'py-2 sm:py-3 min-h-[10vh] flex flex-col justify-center gap-2'
            : 'py-3 sm:py-4'
        }`}
      >
        {hasMinimizedStreams && !isToolDialogOpen ? (
          <div className="flex flex-shrink-0 overflow-x-auto pb-2">
            <div className="flex flex-nowrap items-center gap-2 flex-shrink-0">
              {minimizedStreamCards.map(card => {
                const streamId = card.streamId;
                if (!streamId) {
                  return null;
                }
                const isTerminal = card.kind === 'terminal' || card.id.includes(':terminal');
                const streamTitle = (card.title ?? '').trim();
                const metadataStreamKind = (() => {
                  const raw =
                    card.media && typeof card.media === 'object' && 'metadata' in card.media
                      ? ((card.media as { metadata?: Record<string, unknown> | null }).metadata ??
                        null)
                      : null;
                  if (raw && typeof raw === 'object') {
                    const value = (raw as Record<string, unknown>).streamKind;
                    if (typeof value === 'string') {
                      return value;
                    }
                  }
                  return undefined;
                })();

                let streamLabel: string;
                if (isTerminal) {
                  streamLabel = streamTitle || 'Terminal';
                } else if (metadataStreamKind === 'app' || card.id.includes(':app_')) {
                  streamLabel = streamTitle || 'App';
                } else if (metadataStreamKind === 'desktop' || card.id.includes(':desktop')) {
                  streamLabel = streamTitle || 'Desktop';
                } else if (metadataStreamKind === 'browser' || card.id.includes(':browser')) {
                  streamLabel = streamTitle || 'Browser';
                } else {
                  streamLabel = streamTitle || 'Stream';
                }
                const StreamIcon = isTerminal ? TerminalIcon : Monitor;
                return (
                  <button
                    key={streamId}
                    type="button"
                    onClick={() => handleRestoreStream(streamId)}
                    className="inline-flex items-center gap-2 rounded-lg border border-slate-700/60 bg-slate-800/80 px-3 py-1.5 text-xs font-medium text-slate-200 transition-colors hover:border-sky-500/60 hover:bg-slate-700/80 hover:text-sky-200"
                  >
                    <StreamIcon className="h-3 w-3" />
                    Open {streamLabel}
                  </button>
                );
              })}
            </div>
          </div>
        ) : null}
        <ChatFollowUpPanel
          providerOptions={[]}
          currentProvider={undefined}
          onProviderChange={undefined}
          isSending={loading}
          isStreaming={loading}
          showUnsafeWarning={false}
          followUpMessage={message}
          placeholder={placeholder}
          onMessageChange={setMessage}
          fileInputRef={fileInputRef}
          onFileSelect={handleFileSelect}
          onAttachmentClick={handleAttachmentClick}
          attachedInput={pendingAttachmentSummary}
          onAttachmentRemove={clearPendingAttachment}
          onAbort={stopAvailable ? abortStreaming : undefined}
          onMicrophoneClick={handleMicrophoneClick}
          recordingState={recordingState}
          onSendClick={() => void handleSend()}
          followUpDisabled={sendDisabled}
          layout={inlineMode ? 'inline' : 'default'}
          suggestedFollowUps={followUpSuggestions}
          onSuggestionClick={handleFollowUpSuggestionClick}
          onQueueClick={handleQueue}
          queueDisabled={queueDisabled}
          queueing={queueing}
          queuedMessages={queuedMessages}
          queuedPendingCount={queuedPendingCount}
        />
      </footer>
    </div>
  );

  const dialogContentRef = useRef<HTMLDivElement | null>(null);
  const [dockTopOffset, setDockTopOffset] = useState(96);

  useLayoutEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }

    const updateDockTop = () => {
      const contentEl = dialogContentRef.current;
      if (!contentEl) {
        return;
      }
      let anchorTop = contentEl.getBoundingClientRect().top;
      const headerEl = contentEl.querySelector<HTMLElement>('[data-chat-dialog-header="true"]');
      if (headerEl) {
        anchorTop = headerEl.getBoundingClientRect().top;
      }
      setDockTopOffset(Math.max(0, anchorTop));
    };

    updateDockTop();
    window.addEventListener('resize', updateDockTop);
    window.addEventListener('scroll', updateDockTop, true);
    return () => {
      window.removeEventListener('resize', updateDockTop);
      window.removeEventListener('scroll', updateDockTop, true);
    };
  }, []);

  const desktopDockTop = Math.max(dockTopOffset, 12);
  const publicDockTop = Math.max(dockTopOffset, 0);

  const dialogMaxHeightClass = isPublicLayout ? 'max-h-full' : 'max-h-[calc(100vh-64px)]';
  const baseDialogContentClass = `relative flex h-full flex-1 min-h-0 min-w-0 overflow-visible ${dialogMaxHeightClass}`;
  const desktopSidePaddingClass = showDesktopFloatingDock ? 'lg:pr-[420px]' : '';
  const publicSidePaddingClass = showPublicFloatingDock ? 'xl:pr-[420px]' : '';
  const dialogWidthPaddingClass = isPublicLayout
    ? 'w-full'
    : 'max-w-[1100px] w-full mx-auto px-6 sm:px-8';
  const dialogContentClassName = [
    baseDialogContentClass,
    desktopSidePaddingClass,
    publicSidePaddingClass,
    dialogWidthPaddingClass,
  ]
    .filter(Boolean)
    .join(' ')
    .trim();

  const dialogContent = (
    <div ref={dialogContentRef} className={dialogContentClassName}>
      {mainPanel}
    </div>
  );

  if (!isOpen) {
    return null;
  }

  const publishDialog = (
    <ChatPublishDialog
      isOpen={publishDialogOpen}
      agent={publishAgentConfig}
      onClose={() => setPublishDialogOpen(false)}
    />
  );

  const docsDialog = !isPublicLayout ? (
    <Dialog
      isOpen={docsDialogOpen}
      onClose={() => setDocsDialogOpen(false)}
      title="Session APIs"
      maxWidth="2xl"
    >
      <div className="flex flex-col gap-4">
        <div className="flex flex-nowrap gap-2 border-b border-slate-800/60 pb-2 overflow-x-auto scrollbar-thin scrollbar-thumb-slate-700/70 scrollbar-track-transparent">
          {[
            { id: 'overview', label: 'Overview' },
            { id: 'api', label: 'APIs' },
          ].map(tab => {
            const isActive = docsTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setDocsTab(tab.id as 'overview' | 'api')}
                className={`flex-shrink-0 rounded-t-lg border-b-2 px-4 py-2 text-sm font-semibold transition ${
                  isActive
                    ? 'border-sky-400 text-sky-100'
                    : 'border-transparent text-slate-400 hover:text-slate-200'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>
        <div className="space-y-4 text-sm leading-relaxed text-blue-50/90">
          {docsTab === 'overview' ? (
            <>
              <section className="space-y-2">
                <p>
                  Chats run entirely on your desktop. The root agent exposes the same HTTP surface
                  used by the MCP bridge, so local automations can open or continue conversations
                  without extra credentials.
                </p>
              </section>
              <section>
                <ul className="list-disc space-y-1 pl-5 text-blue-50/80">
                  <li>
                    Use `p1_system_create_chat` to start a fresh conversation with attachments.
                  </li>
                  <li>
                    Add a `context` string when creating the chat to feed hidden instructions to the
                    provider (not shown to the end user).
                  </li>
                  <li>
                    Use `p1_system_send_follow_up_chat` to continue an existing session (pass the
                    `session_id` from the first response).
                  </li>
                  <li>
                    Image attachments are auto-compressed to ≤50KB; larger images are automatically
                    resized.
                  </li>
                  <li>
                    Both endpoints live under `POST /agents/root-agent/tools/execute` on localhost.
                  </li>
                  <li>
                    Publishing a chat exposes a secure domain. Toggle{' '}
                    <code className="font-mono text-[11px]">Require API key</code> in the Publishing
                    tab to generate keys for remote callers (they must send
                    <code className="mx-1 font-mono text-[11px] text-sky-200">X-API-Key</code> with
                    every request).
                  </li>
                </ul>
              </section>
            </>
          ) : (
            <>
              <section className="space-y-2">
                <h3 className="text-base font-semibold text-sky-200">Create chat</h3>
                <p>
                  Spawn a new session with an initial user instruction and optional attachments.
                  Save the `Session:` identifier from the response for follow-ups.
                </p>
                <CopyableCodeSnippet code={createChatCurlSnippet} language="bash" />
              </section>
              <section className="space-y-2">
                <h3 className="text-base font-semibold text-sky-200">Send follow-up</h3>
                <p>
                  Continue a session by sending another prompt. The desktop runtime injects the
                  recent conversation history automatically.
                </p>
                <CopyableCodeSnippet code={followUpCurlSnippet} language="bash" />
                <p className="text-xs text-slate-400">
                  If the agent is published with API keys enabled, include the header
                  <code className="mx-1 font-mono text-[11px] text-sky-200">
                    X-API-Key: &lt;key&gt;
                  </code>{' '}
                  when calling these endpoints.
                </p>
              </section>
            </>
          )}
        </div>
      </div>
    </Dialog>
  ) : null;

  const exportDialog = (
    <ChatExportDialog
      isOpen={exportDialogOpen}
      onClose={() => {
        setExportDialogOpen(false);
        setCopyStatus('idle');
      }}
      exportJson={exportJson}
      copyStatus={copyStatus}
      onDownload={handleDownloadExport}
      onCopy={handleCopyExport}
      sessionId={sessionId}
    />
  );

  const renameDialog = (
    <Dialog
      isOpen={renameDialogOpen}
      onClose={() => {
        if (renameSubmitting) {
          return;
        }
        setRenameDialogOpen(false);
      }}
      title="Rename Chat"
      maxWidth="sm"
    >
      <div className="space-y-4">
        <div className="space-y-2">
          <label htmlFor="chat-rename-input" className="block text-sm font-semibold text-slate-100">
            Chat name
          </label>
          <input
            id="chat-rename-input"
            type="text"
            value={renameValue}
            disabled={renameSubmitting}
            onChange={event => setRenameValue(event.target.value)}
            className="w-full rounded-lg border border-slate-700/70 bg-slate-900/80 px-3 py-2 text-sm text-slate-100 shadow-inner focus:border-sky-400/60 focus:outline-none focus:ring-1 focus:ring-sky-500/50"
            placeholder="Name this chat"
          />
          <p className="text-xs text-slate-400">
            This updates the session title shown in chat history.
          </p>
        </div>
        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={() => setRenameDialogOpen(false)}
            disabled={renameSubmitting}
            className="rounded-lg border border-slate-700/70 px-3 py-2 text-sm text-slate-200 transition hover:bg-slate-800/80 disabled:opacity-60"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => void handleRenameChat()}
            disabled={renameSubmitting || renameValue.trim().length === 0}
            className="rounded-lg bg-sky-600 px-3 py-2 text-sm font-semibold text-white transition hover:bg-sky-500 disabled:opacity-60"
          >
            {renameSubmitting ? 'Saving…' : 'Save'}
          </button>
        </div>
      </div>
    </Dialog>
  );

  const deleteDialog = (
    <Dialog
      isOpen={deleteDialogOpen}
      onClose={() => {
        if (deleteSubmitting) {
          return;
        }
        setDeleteDialogOpen(false);
      }}
      title="Delete Chat"
      maxWidth="sm"
    >
      <div className="space-y-4 text-sm text-slate-200">
        <p>
          Delete <span className="font-semibold text-white">“{sessionTitle}”</span>? This removes
          the transcript, attachments, recordings, and live-stream assets associated with this
          session.
        </p>
        <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-100">
          This action cannot be undone.
        </div>
        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={() => setDeleteDialogOpen(false)}
            disabled={deleteSubmitting}
            className="rounded-lg border border-slate-700/70 px-3 py-2 text-sm text-slate-200 transition hover:bg-slate-800/80 disabled:opacity-60"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => void handleDeleteChat()}
            disabled={deleteSubmitting}
            className="rounded-lg bg-rose-600 px-3 py-2 text-sm font-semibold text-white transition hover:bg-rose-500 disabled:opacity-60"
          >
            {deleteSubmitting ? 'Deleting…' : 'Delete'}
          </button>
        </div>
      </div>
    </Dialog>
  );

  const viewConfigDialog = (
    <Dialog
      isOpen={viewConfigDialogOpen}
      onClose={() => setViewConfigDialogOpen(false)}
      title="Session Configuration"
      maxWidth="lg"
    >
      <div className="space-y-4">
        <div className="flex flex-wrap gap-2">
          {[
            { id: 'session', label: 'Session' },
            { id: 'tools', label: 'Tools' },
            { id: 'profiles', label: 'Profiles' },
          ].map(tab => {
            const isActive = viewConfigTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setViewConfigTab(tab.id as 'session' | 'tools' | 'profiles')}
                className={`rounded-lg border px-3 py-1.5 text-sm font-semibold transition ${
                  isActive
                    ? 'border-sky-400 bg-sky-500/10 text-sky-100'
                    : 'border-slate-700/70 text-slate-200 hover:border-sky-400/50 hover:text-sky-50'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        {viewConfigTab === 'session' ? (
          <div className="space-y-2 text-sm text-slate-200">
            <div className="flex items-center justify-between rounded-lg border border-slate-800/70 bg-slate-900/70 px-3 py-2">
              <span className="text-slate-400">Agent</span>
              <span className="font-semibold text-slate-100">
                {sessionConfigSummary.agentName ?? 'Agent'}
              </span>
            </div>
            <div className="flex items-center justify-between rounded-lg border border-slate-800/70 bg-slate-900/70 px-3 py-2">
              <span className="text-slate-400">Provider</span>
              <span className="font-semibold text-slate-100">
                {sessionConfigSummary.provider ?? 'Unknown'}
              </span>
            </div>
            <div className="flex items-center justify-between rounded-lg border border-slate-800/70 bg-slate-900/70 px-3 py-2">
              <span className="text-slate-400">Model</span>
              <span className="font-semibold text-slate-100">
                {sessionConfigSummary.model ?? 'Not recorded'}
              </span>
            </div>
            <div className="flex items-center justify-between rounded-lg border border-slate-800/70 bg-slate-900/70 px-3 py-2">
              <span className="text-slate-400">Agent Version</span>
              <span className="font-semibold text-slate-100">
                {sessionConfigSummary.agentVersion ?? 'Not recorded'}
              </span>
            </div>
          </div>
        ) : null}

        {viewConfigTab === 'tools' ? (
          <div className="space-y-2 text-sm text-slate-200">
            {toolSummary.length === 0 ? (
              <p className="text-slate-400">No tools have run in this session yet.</p>
            ) : (
              <div className="rounded-lg border border-slate-800/70 bg-slate-900/70">
                <ul className="divide-y divide-slate-800/70">
                  {toolSummary.map(item => (
                    <li key={item.name} className="flex items-center justify-between px-3 py-2">
                      <span className="font-semibold text-slate-100">{item.name}</span>
                      <span className="text-xs text-slate-400">
                        {item.count} run{item.count === 1 ? '' : 's'}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        ) : null}

        {viewConfigTab === 'profiles' ? (
          <div className="space-y-2 text-sm text-slate-200">
            <div className="flex items-center justify-between rounded-lg border border-slate-800/70 bg-slate-900/70 px-3 py-2">
              <span className="text-slate-400">Browser Profile</span>
              <span className="font-semibold text-slate-100">
                {sessionProfiles.browserProfileId ?? 'Not captured'}
              </span>
            </div>
            <div className="flex items-center justify-between rounded-lg border border-slate-800/70 bg-slate-900/70 px-3 py-2">
              <span className="text-slate-400">Terminal Profile</span>
              <span className="font-semibold text-slate-100">
                {sessionProfiles.terminalProfileId ?? 'Not captured'}
              </span>
            </div>
          </div>
        ) : null}
      </div>
    </Dialog>
  );

  const shouldShowApprovalDialog = Boolean(pendingToolApproval && !approvalDialogDismissed);

  const extractReasonString = (value: unknown): string | null => {
    if (typeof value === 'string') {
      const trimmed = value.trim();
      return trimmed.length > 0 ? trimmed : null;
    }
    if (Array.isArray(value)) {
      for (const entry of value) {
        const candidate = extractReasonString(entry);
        if (candidate) {
          return candidate;
        }
      }
    }
    if (value && typeof value === 'object') {
      return extractReasonString((value as Record<string, unknown>).text);
    }
    return null;
  };

  const approvalReason = useMemo(() => {
    if (!pendingToolApproval) {
      return null;
    }
    const messageReason = extractReasonString(pendingToolApproval.message);
    if (messageReason) {
      return messageReason;
    }
    const candidateKeys = ['x_aglit_ai_tool_reason', 'toolReason', 'reason', 'description', 'note'];
    const args = pendingToolApproval.tool?.arguments;
    if (args && typeof args === 'object' && !Array.isArray(args)) {
      for (const key of candidateKeys) {
        if (key in args) {
          const value = (args as Record<string, unknown>)[key];
          const extracted = extractReasonString(value);
          if (extracted) {
            return extracted;
          }
        }
      }
    }
    return null;
  }, [pendingToolApproval]);

  const approvalDialog =
    pendingToolApproval && shouldShowApprovalDialog ? (
      <Dialog
        isOpen
        onClose={() => setApprovalDialogDismissed(true)}
        title="Tool Approval Required"
        maxWidth="lg"
      >
        <div className="space-y-4 text-sm text-blue-50/90">
          <div className="space-y-1">
            <p className="text-xs uppercase tracking-wide text-blue-200/70">Tool</p>
            <p className="text-base font-semibold text-white">
              {pendingToolApproval.tool?.name ??
                pendingToolApproval.tool?.resolvedId ??
                'Tool Request'}
            </p>
            <p className="text-xs text-blue-200/70">
              Session {pendingToolApproval.sessionId ?? currentSession?.id ?? '—'}
            </p>
          </div>
          {pendingToolApproval.message ? (
            <div className="rounded-lg border border-blue-500/30 bg-blue-500/10 p-3 text-sm text-blue-100">
              {pendingToolApproval.message}
            </div>
          ) : null}
          <div className="rounded-lg border border-amber-400/20 bg-amber-500/10 p-3 text-xs text-amber-100">
            <p className="text-[11px] uppercase tracking-wide text-amber-200/90">Reason</p>
            <p className="text-sm text-amber-50">{approvalReason ?? 'No reason was provided.'}</p>
          </div>
          {pendingToolApproval.tool?.arguments ? (
            <details className="rounded-lg border border-slate-700/60 bg-slate-900/60 p-3 text-xs text-slate-200">
              <summary className="cursor-pointer text-sm font-semibold text-slate-100">
                Arguments
              </summary>
              <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap text-[11px] font-mono text-slate-200">
                {JSON.stringify(pendingToolApproval.tool.arguments, null, 2)}
              </pre>
            </details>
          ) : null}
          <div className="flex flex-wrap justify-end gap-3 pt-2">
            <button
              type="button"
              className="rounded-lg border border-slate-600/60 px-4 py-2 text-sm text-slate-200 hover:bg-slate-800/60 disabled:opacity-60"
              onClick={() => {
                if (!pendingToolApproval) {
                  return;
                }
                void handleRejectTool(pendingToolApproval.id);
                setApprovalDialogDismissed(true);
              }}
              disabled={!pendingToolApproval}
            >
              Reject
            </button>
            <button
              type="button"
              className="rounded-lg border border-emerald-500/50 bg-emerald-500/20 px-4 py-2 text-sm font-semibold text-emerald-100 hover:bg-emerald-500/30 disabled:opacity-60"
              onClick={() => {
                if (!pendingToolApproval) {
                  return;
                }
                void handleApproveTool(pendingToolApproval.id);
              }}
              disabled={approvingToolId === pendingToolApproval.id}
            >
              {approvingToolId === pendingToolApproval.id ? 'Approving…' : 'Approve'}
            </button>
          </div>
        </div>
      </Dialog>
    ) : null;

  if (isPublicLayout) {
    return (
      <>
        {dialogContent}
        {showPublicFloatingDock ? (
          <div
            className="pointer-events-none fixed right-4 bottom-4 z-[100000] hidden xl:flex"
            style={{ top: `${publicDockTop}px` }}
          >
            <div className="pointer-events-auto flex">
              <LiveStreamDock
                streams={readyStreamCards}
                placement="side"
                onOpenStream={handleOpenLiveStream}
                onMinimizeStream={handleMinimizeStream}
                onCloseStream={handleCloseStream}
                className="flex w-[360px]"
                stickyClassName="top-0 max-h-full overflow-y-auto pr-0"
                forceVisible
              />
            </div>
          </div>
        ) : null}
        {publishDialog}
        {docsDialog}
        {exportDialog}
        {viewConfigDialog}
        {renameDialog}
        {deleteDialog}
        {approvalDialog}
        {activeStreamCard && !isToolDialogOpen ? (
          <ChatLiveStreamWindow
            stream={activeStreamCard}
            agentId={agentId}
            onDismiss={handleCloseLiveStream}
            onMinimize={handleMinimizeStream}
            onClose={handleCloseStream}
            formatRelativeTime={formatRelativeStreamTime}
          />
        ) : null}
      </>
    );
  }

  return (
    <>
      <Dialog
        isOpen={isOpen}
        onClose={resetAndClose}
        maxWidth="4xl"
        showCloseButton
        headerContent={null}
        zIndex={99999}
        variant="default"
        contentClassName="p-0"
        overlayPaddingClassName="px-12 sm:px-16 py-12"
        className={showDesktopFloatingDock ? 'lg:mr-[400px]' : ''}
      >
        {mainPanel}
      </Dialog>

      {showDesktopFloatingDock && !isToolDialogOpen
        ? ReactDOM.createPortal(
            <>
              <div className="pointer-events-none fixed bottom-4 left-0 right-0 z-[100000] flex justify-center px-4 lg:hidden">
                <div className="pointer-events-auto w-full max-w-5xl">
                  <LiveStreamDock
                    streams={readyStreamCards}
                    placement="bottom"
                    onOpenStream={handleOpenLiveStream}
                    onMinimizeStream={handleMinimizeStream}
                    onCloseStream={handleCloseStream}
                    className="w-full"
                    forceVisible
                  />
                </div>
              </div>

              <div
                className="pointer-events-none fixed right-12 sm:right-16 bottom-12 z-[100000] hidden lg:flex"
                style={{ top: '36px' }}
              >
                <div className="pointer-events-auto flex">
                  <LiveStreamDock
                    streams={readyStreamCards}
                    placement="side"
                    onOpenStream={handleOpenLiveStream}
                    onMinimizeStream={handleMinimizeStream}
                    onCloseStream={handleCloseStream}
                    className="flex w-[384px]"
                    stickyClassName="top-0 max-h-full overflow-y-auto pr-0"
                    forceVisible
                  />
                </div>
              </div>
            </>,
            document.body
          )
        : null}

      {publishDialog}
      {docsDialog}
      {exportDialog}
      {viewConfigDialog}
      {renameDialog}
      {deleteDialog}
      {approvalDialog}
      {activeStreamCard && !isToolDialogOpen ? (
        <ChatLiveStreamWindow
          stream={activeStreamCard}
          agentId={agentId}
          onDismiss={handleCloseLiveStream}
          onMinimize={handleMinimizeStream}
          onClose={handleCloseStream}
          formatRelativeTime={formatRelativeStreamTime}
        />
      ) : null}
    </>
  );
});

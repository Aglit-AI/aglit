import {
  Fragment,
  type KeyboardEvent,
  type MouseEvent,
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import type {
  LiveStream,
  SessionConversation,
  SessionMessageAttachment,
  SessionPausedAction,
  ToolExecutionRecord,
  VisualFrame,
} from '@aglit-ai/types';
import { deriveStreamTitle, deriveToolIcon } from '@aglit-ai/types';
import {
  AlertCircle,
  AlertTriangle,
  Bot,
  ChevronLeft,
  ChevronRight,
  Loader2,
  MessageCircle,
  Paperclip,
  User,
  Wrench,
} from 'lucide-react';

import { deriveStreamTargetHints, findStreamForToolPreview } from '../../stores/liveStreamStore';
import {
  computeNormalizedAnnotationBox,
  extractAnnotationMetadata,
} from '../../utils/annotationMetadata';
import { ENABLE_SESSION_DEBUG_LOGS, sessionDebugLog } from '../../utils/debugFlags';
import {
  buildSessionAssetUrl as convertSessionAssetUri,
  resolveSessionAssetSrc,
} from '../../utils/sessionAssetUtils';
import { Dialog } from '../Dialog';
import MarkdownRenderer from '../MarkdownRenderer';
import { SecureImage } from '../shared/SecureMedia';
import { stripPastedTags } from './PastedContentInput';
import { ToolDetailDialog } from './ToolDetailDialog';
import { canonicalizeToolIdentifier, normalizeToolIdentifier } from './toolIdentifiers';

const preserveCodexMarkerText = (text: string): string => {
  if (typeof text !== 'string' || text.length === 0) {
    return '';
  }

  if (!text.includes('**<')) {
    return text;
  }

  const markerPattern = /\*\*<(\/?[^<>]+)>\*\*/g;
  return text.replace(markerPattern, (_match, inner) => `&lt;${inner}&gt;`);
};

const decodeCodexMarkersForPlainText = (text: string): string => {
  if (typeof text !== 'string' || text.length === 0) {
    return '';
  }
  if (!text.includes('&lt;')) {
    return text;
  }
  return text.replace(/&lt;(\/?[^<>]+)&gt;/g, (_match, inner) => `<${inner}>`);
};

const stripCodexBoldWrapper = (text: string): string => {
  if (typeof text !== 'string') {
    return '';
  }
  const trimmed = text.trim();
  const match = trimmed.match(/^\*\*([\s\S]+?)\*\*$/);
  if (match) {
    return match[1].trim();
  }
  return text;
};

const resolveToolExecutionKey = (execution: ToolExecutionRecord, fallback: string): string => {
  if (execution && typeof execution.id === 'string' && execution.id.trim().length > 0) {
    return execution.id.trim();
  }
  const timestampSource =
    typeof execution?.timestamp === 'string' || execution?.timestamp instanceof Date
      ? new Date(execution.timestamp).getTime()
      : Date.now();
  const toolName = execution?.toolName || 'tool';
  return `${fallback}-${toolName}-${timestampSource}`;
};

const extractAppIcon = (record?: Record<string, unknown> | null): string | null => {
  if (!record) {
    return null;
  }
  const rawIcon = record.appIcon;
  if (typeof rawIcon === 'string') {
    const trimmed = rawIcon.trim();
    if (trimmed.length > 0) {
      return trimmed;
    }
  }
  return null;
};

const resolveToolAppIcon = (
  execution: ToolExecutionRecord,
  pendingApproval?: SessionPausedAction | null
): string | null => {
  // 1. Check explicit appIcon in metadata
  const metadataIcon = extractAppIcon(execution.metadata as Record<string, unknown> | undefined);
  if (metadataIcon) {
    return metadataIcon;
  }

  // 2. Check result metadata
  const resultMeta =
    execution.result &&
    typeof execution.result === 'object' &&
    (execution.result as any)?._meta &&
    typeof (execution.result as any)._meta === 'object'
      ? ((execution.result as any)._meta as Record<string, unknown>)
      : null;
  const resultIcon = extractAppIcon(resultMeta);
  if (resultIcon) {
    return resultIcon;
  }

  // 3. Check pending approval tool
  const pendingIcon =
    pendingApproval &&
    pendingApproval.tool &&
    typeof pendingApproval.tool === 'object' &&
    'appIcon' in pendingApproval.tool
      ? extractAppIcon(pendingApproval.tool as Record<string, unknown>)
      : null;
  if (pendingIcon) {
    return pendingIcon;
  }

  // 4. Derive icon from tool name as fallback
  return deriveToolIcon(execution.toolName);
};

const TOOL_PREVIEW_BLACKLIST = new Set<string>([
  'p1_desktop_list_terminals',
  'p1_desktop_open',
  'p1_browser_navigate',
  'p1_browser-debugger_navigate',
  'p1_browser_navigate_with_network_logs',
  'p1_terminal_open_terminal',
]);

/**
 * Tools that are completely hidden from UI. These are wrapper tools that call
 * the internal tools/execute endpoint - the nested tools emit their own events
 * and will appear in the timeline, so we don't need to show the wrapper.
 */
const HIDDEN_WRAPPER_TOOLS = new Set<string>(['p1_system_execute_tool', 'p1_system_execute_tools']);

const shouldSuppressToolPreview = (normalizedToolId?: string | null): boolean => {
  if (typeof normalizedToolId !== 'string' || normalizedToolId.length === 0) {
    return false;
  }
  return TOOL_PREVIEW_BLACKLIST.has(normalizedToolId);
};

const formatToolReasonText = (value?: string | null): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }
  return `${trimmed.charAt(0).toUpperCase()}${trimmed.slice(1)}`;
};

type ToolPreviewData = {
  frameSrc: string | null;
  overlay: { xPercent: number; yPercent: number } | null;
  streamLabel: string | null;
  streamIcon: string | null;
  suppressed: boolean;
};

const resolveToolDisplayName = (
  execution: ToolExecutionRecord,
  pendingApproval?: SessionPausedAction | null
): string | null => {
  const metadata = execution.metadata as Record<string, unknown> | undefined;
  const metadataDisplayName =
    typeof metadata?.displayName === 'string' && metadata.displayName.trim().length > 0
      ? metadata.displayName.trim()
      : null;
  if (metadataDisplayName) {
    return metadataDisplayName;
  }
  const executionDisplayName =
    typeof execution.displayName === 'string' && execution.displayName.trim().length > 0
      ? execution.displayName.trim()
      : null;
  if (executionDisplayName) {
    return executionDisplayName;
  }
  const pendingDisplayName =
    typeof pendingApproval?.tool?.displayName === 'string' &&
    pendingApproval.tool.displayName.trim().length > 0
      ? pendingApproval.tool.displayName.trim()
      : typeof pendingApproval?.tool?.name === 'string' &&
          pendingApproval.tool.name.trim().length > 0
        ? pendingApproval.tool.name.trim()
        : null;
  if (pendingDisplayName) {
    return pendingDisplayName;
  }
  return null;
};

const clamp = (value: number, min = 0, max = 1): number => Math.min(Math.max(value, min), max);

const toFiniteNumber = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;

const toIdentifierString = (value: unknown): string | undefined => {
  if (typeof value === 'string' && value.trim().length > 0) {
    return value.trim();
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }
  return undefined;
};

const getLatestVisualFrameEntry = (stream?: LiveStream | null): VisualFrame | null => {
  if (!stream?.frames || stream.frames.length === 0) {
    return null;
  }
  for (let i = stream.frames.length - 1; i >= 0; i -= 1) {
    const frame = stream.frames[i];
    if (frame && frame.type === 'visual') {
      return frame as VisualFrame;
    }
  }
  return null;
};

const isClickToolIdentifier = (normalizedToolId: string): boolean => {
  if (!normalizedToolId) {
    return false;
  }
  return (
    normalizedToolId.includes('_click') ||
    normalizedToolId.endsWith('click') ||
    normalizedToolId.includes('pointer')
  );
};

const computeClickOverlay = (
  args: Record<string, any>,
  frame: VisualFrame
): { xPercent: number; yPercent: number } | null => {
  const baseWidth =
    frame.viewportWidth ?? frame.captureWidth ?? frame.displayBounds?.width ?? undefined;
  const baseHeight =
    frame.viewportHeight ?? frame.captureHeight ?? frame.displayBounds?.height ?? undefined;
  if (!baseWidth || !baseHeight) {
    return null;
  }

  const rawX =
    toFiniteNumber(args.x) ??
    toFiniteNumber(args.screenX) ??
    toFiniteNumber(args.clientX) ??
    toFiniteNumber(args.point?.x);
  const rawY =
    toFiniteNumber(args.y) ??
    toFiniteNumber(args.screenY) ??
    toFiniteNumber(args.clientY) ??
    toFiniteNumber(args.point?.y);

  if (rawX == null || rawY == null) {
    return null;
  }

  let adjustedX = rawX;
  let adjustedY = rawY;

  const coordinateSystem =
    typeof args.coordinateSystem === 'string' ? args.coordinateSystem.toLowerCase() : 'screen';

  if (coordinateSystem === 'screen' && frame.displayBounds) {
    if (frame.displayBounds.x !== undefined) {
      adjustedX -= frame.displayBounds.x;
    }
    if (frame.displayBounds.y !== undefined) {
      adjustedY -= frame.displayBounds.y;
    }
  }

  if (
    coordinateSystem === 'viewport' &&
    (frame.scrollX !== undefined || frame.scrollY !== undefined)
  ) {
    adjustedX += frame.scrollX ?? 0;
    adjustedY += frame.scrollY ?? 0;
  }

  if (
    coordinateSystem === 'window' &&
    (frame.offsetX !== undefined || frame.offsetY !== undefined)
  ) {
    adjustedX += frame.offsetX ?? 0;
    adjustedY += frame.offsetY ?? 0;
  }

  const xPercent = clamp(adjustedX / baseWidth);
  const yPercent = clamp(adjustedY / baseHeight);
  return { xPercent, yPercent };
};

type ToolPreviewResolution = {
  stream: LiveStream | null;
  frame: VisualFrame | null;
  streamId: string | null;
  streamIcon: string | null;
};

const resolveToolPreviewFrame = ({
  normalizedToolId,
  args,
  metadata,
  streams,
  resolveStreamById,
}: {
  normalizedToolId: string;
  args: Record<string, any>;
  metadata?: Record<string, any>;
  streams: LiveStream[];
  resolveStreamById?: (streamId: string) => LiveStream | null;
}): ToolPreviewResolution => {
  if (!normalizedToolId) {
    return { stream: null, frame: null, streamId: null, streamIcon: null };
  }

  const hints = deriveStreamTargetHints(args, metadata ? [metadata] : undefined);
  const rawCandidates = [
    toIdentifierString(args.streamId),
    typeof hints.streamId === 'string' ? hints.streamId : null,
  ];
  const candidateStreamIds = rawCandidates
    .map(candidate => (typeof candidate === 'string' ? candidate.trim() : ''))
    .filter((candidate, index, array): candidate is string => {
      if (!candidate) {
        return false;
      }
      return array.indexOf(candidate) === index;
    });

  let resolvedStream: LiveStream | null = null;
  let resolvedStreamId: string | null = null;
  for (const candidate of candidateStreamIds) {
    const stream =
      resolveStreamById?.(candidate) ??
      streams.find(existing => existing.streamId === candidate) ??
      null;
    if (stream) {
      resolvedStream = stream;
      resolvedStreamId = stream.streamId ?? candidate;
      break;
    }
    if (!resolvedStreamId) {
      resolvedStreamId = candidate;
    }
  }

  // If no direct streamId match, try matching by appId/windowId using hints
  if (!resolvedStream && streams.length > 0) {
    resolvedStream = findStreamForToolPreview(normalizedToolId, streams, hints);
    if (resolvedStream) {
      resolvedStreamId = resolvedStream.streamId;
    }
  }

  if (!resolvedStream) {
    return {
      stream: null,
      frame: null,
      streamId: resolvedStreamId ?? null,
      streamIcon: null,
    };
  }

  const frame = getLatestVisualFrameEntry(resolvedStream);
  return {
    stream: resolvedStream,
    frame,
    streamId: resolvedStreamId ?? resolvedStream.streamId ?? null,
    streamIcon: resolvedStream.appIcon ?? null,
  };
};

const hasRenderableContent = (content: unknown): boolean => {
  if (typeof content === 'string') {
    return content.trim().length > 0;
  }
  if (Array.isArray(content)) {
    return content.some(entry => hasRenderableContent(entry));
  }
  if (content && typeof content === 'object') {
    const record = content as Record<string, unknown>;
    if (typeof record.text === 'string' && record.text.trim().length > 0) {
      return true;
    }
    if (typeof record.content === 'string' && record.content.trim().length > 0) {
      return true;
    }
    if (Array.isArray(record.content)) {
      return hasRenderableContent(record.content);
    }
    if (Array.isArray(record.delta)) {
      return hasRenderableContent(record.delta);
    }
    if (record.message) {
      return hasRenderableContent(record.message);
    }
    return false;
  }
  return false;
};

const flattenStructuredData = (value: unknown, prefix: string): string[] => {
  const lines: string[] = [];

  const append = (linePrefix: string, primitive: unknown) => {
    if (primitive === undefined) {
      lines.push(`${linePrefix}: undefined`);
    } else if (primitive === null) {
      lines.push(`${linePrefix}: null`);
    } else if (primitive instanceof Date) {
      lines.push(`${linePrefix}: ${primitive.toISOString()}`);
    } else if (typeof primitive === 'object') {
      lines.push(`${linePrefix}: ${JSON.stringify(primitive, null, 2)}`);
    } else {
      lines.push(`${linePrefix}: ${String(primitive)}`);
    }
  };

  const walk = (current: unknown, currentPrefix: string) => {
    if (current === null || current === undefined) {
      append(currentPrefix, current);
      return;
    }

    if (Array.isArray(current)) {
      if (current.length === 0) {
        append(currentPrefix, '[]');
        return;
      }
      current.forEach((item, index) => {
        const nextPrefix = `${currentPrefix}[${index}]`;
        if (typeof item === 'object' && item !== null) {
          walk(item, nextPrefix);
        } else {
          append(nextPrefix, item);
        }
      });
      return;
    }

    if (current instanceof Date) {
      append(currentPrefix, current.toISOString());
      return;
    }

    if (typeof current === 'object') {
      const entries = Object.entries(current as Record<string, unknown>);
      if (entries.length === 0) {
        append(currentPrefix, '{}');
        return;
      }
      entries.forEach(([key, nested]) => {
        const nextPrefix = currentPrefix ? `${currentPrefix}.${key}` : key;
        if (typeof nested === 'object' && nested !== null && !(nested instanceof Date)) {
          walk(nested, nextPrefix);
        } else {
          append(nextPrefix, nested);
        }
      });
      return;
    }

    append(currentPrefix, current);
  };

  walk(value, prefix);
  return lines;
};

/**
 * Checks if a message is a user action message (like terminal input, desktop click, etc.)
 * User action messages have metadata with action or toolName fields indicating the action type.
 */
const isUserActionMessage = (message: any): boolean => {
  if (!message || message.role !== 'user') {
    return false;
  }
  const metadata = message.metadata as Record<string, unknown> | undefined;
  if (!metadata) {
    return false;
  }
  // Check for action-type metadata that indicates this is a user-initiated tool action
  const hasAction = typeof metadata.action === 'string' && metadata.action.length > 0;
  const hasToolName = typeof metadata.toolName === 'string' && metadata.toolName.length > 0;
  const isUserSource = metadata.source === 'user';
  return isUserSource && (hasAction || hasToolName);
};

/**
 * Extracts a tool-like record from a user action message for rendering as a pill
 */
const userActionMessageToTool = (message: any): ToolExecutionRecord | null => {
  if (!isUserActionMessage(message)) {
    return null;
  }
  const metadata = message.metadata as Record<string, unknown>;
  const toolName = (metadata.toolName as string) || (metadata.action as string) || 'user_action';

  // Derive a user-friendly display name
  const displayName = (() => {
    const action = metadata.action as string | undefined;
    if (action === 'terminal_type') {
      return 'Terminal Input';
    }
    if (action === 'desktop_click') {
      return 'Click';
    }
    if (action === 'desktop_type') {
      return 'Type';
    }
    if (action === 'desktop_scroll') {
      return 'Scroll';
    }
    // Fallback: prettify the tool name
    return toolName
      .replace(/^p1_/, '')
      .replace(/_/g, ' ')
      .replace(/\b\w/g, c => c.toUpperCase());
  })();

  return {
    id: `user-action-${message.timestamp instanceof Date ? message.timestamp.getTime() : Date.now()}`,
    toolName,
    displayName,
    timestamp: message.timestamp,
    arguments: {
      text: metadata.rawInput ?? (typeof message.content === 'string' ? message.content : ''),
      windowId: metadata.terminalSessionId ?? metadata.windowId,
      streamId: metadata.streamId,
    },
    result: null,
    status: 'completed',
    isError: false,
    metadata: {
      ...metadata,
      source: 'user',
      isUserAction: true,
    },
  } as unknown as ToolExecutionRecord;
};

export interface ChatTimelineItem {
  type: 'message' | 'tool' | 'tool-group' | 'user_actions';
  timestamp: Date;
  data: any;
}

interface ChatTimelineProps {
  items: ChatTimelineItem[];
  session: SessionConversation;
  latestAssistantMessage: SessionConversation['messages'][number] | null;
  collapsedMessages: Record<string, boolean>;
  onToggleMessageCollapsed: (key: string) => void;
  expandedTools: Set<number>;
  expandedArgs: Set<number>;
  onToggleToolExpanded: (index: number) => void;
  onToggleArgsExpanded: (index: number) => void;
  pendingToolApproval: SessionPausedAction | null;
  onApproveTool?: (executionId: string, payload?: unknown) => Promise<void>;
  onRejectTool?: (executionId: string) => Promise<void>;
  approvingToolId?: string | null;
  formatTimestamp: (date: Date) => string;
  isStreaming: boolean;
  agentName?: string | null;
  agentShortDescription?: string | null;
  examplePhrases?: string[];
  onExamplePhraseSelect?: (phrase: string) => void;
  showExampleChipsInEmptyState?: boolean;
  onToolDialogToggle?: (isOpen: boolean) => void;
  exampleCarouselVariant?: 'default' | 'compact';
  isDialogOpen?: boolean;
  onOpenApprovalDialog?: () => void;
  onAssistantDialogOpen?: () => void;
  isSessionActive: boolean;
  wasSessionManuallyStopped: boolean;
  liveStreams: LiveStream[];
  resolveStreamById?: (streamId: string) => LiveStream | null;
  /** Whether agent mode (auto-approve tools) is enabled */
  isAgentModeEnabled?: boolean;
  /** Callback to toggle agent mode - shows warning dialog when enabling */
  onToggleAgentMode?: () => void;
  /** Counter that increments when user sends a message - triggers scroll to bottom */
  userMessageSentCounter?: number;
  /** Show hidden/thought messages expanded for debugging */
  showHiddenMessages?: boolean;
}

type AssistantChainMessage = SessionConversation['messages'][number] & {
  tools?: ToolExecutionRecord[];
};

type AssistantChainDialogPayload = {
  messages: AssistantChainMessage[];
};

type AssistantMessageWithChain = AssistantChainMessage & {
  __assistantChain?: AssistantChainMessage[];
};

const normalizeToolTimestamp = (tool: ToolExecutionRecord | undefined): number => {
  if (!tool) {
    return 0;
  }
  const { timestamp } = tool;
  if (timestamp instanceof Date) {
    return timestamp.getTime();
  }
  if (typeof timestamp === 'string' || typeof timestamp === 'number') {
    const parsed = new Date(timestamp);
    const value = parsed.getTime();
    return Number.isFinite(value) ? value : 0;
  }
  return 0;
};

const cloneAssistantMessageForChain = (message: AssistantChainMessage): AssistantChainMessage => {
  const clonedTools = Array.isArray(message.tools)
    ? [...(message.tools as ToolExecutionRecord[])].filter((tool): tool is ToolExecutionRecord =>
        Boolean(tool)
      )
    : [];
  return {
    ...message,
    tools: clonedTools,
  };
};

const buildAssistantMessageKey = (message: AssistantChainMessage): string => {
  const timestamp = toTimestampValue(message.timestamp) ?? 0;
  const explicitId =
    typeof (message as { id?: string }).id === 'string'
      ? ((message as { id?: string }).id as string)
      : '';
  const toolUseId = typeof message.toolUseId === 'string' ? message.toolUseId : '';
  const contentSignature =
    typeof message.content === 'string'
      ? message.content
      : (() => {
          try {
            return JSON.stringify(message.content ?? '');
          } catch {
            return String(message.content ?? '');
          }
        })();
  return `${toolUseId}::${explicitId}::${timestamp}::${contentSignature}`;
};

const cloneAssistantChainMessages = (chain: AssistantChainMessage[]): AssistantChainMessage[] =>
  chain.map(cloneAssistantMessageForChain);

const buildAssistantDialogChain = (message: AssistantChainMessage): AssistantChainMessage[] => {
  const chainSource = Array.isArray((message as AssistantMessageWithChain).__assistantChain)
    ? ((message as AssistantMessageWithChain).__assistantChain as AssistantChainMessage[])
    : [message];
  const normalized = chainSource.length > 0 ? chainSource : [message];
  return cloneAssistantChainMessages(normalized);
};

const createToolKey = (tool: ToolExecutionRecord | null | undefined, fallback: string): string => {
  if (!tool) {
    return fallback;
  }
  if (typeof tool.id === 'string' && tool.id.trim().length > 0) {
    return `id:${tool.id.trim()}`;
  }
  return resolveToolExecutionKey(tool, fallback);
};

const areAssistantChainsEqual = (
  previous: AssistantChainMessage[] | undefined,
  next: AssistantChainMessage[]
): boolean => {
  if (!previous) {
    return false;
  }
  if (previous.length !== next.length) {
    return false;
  }
  for (let i = 0; i < previous.length; i += 1) {
    if (buildAssistantMessageKey(previous[i]) !== buildAssistantMessageKey(next[i])) {
      return false;
    }
    const prevTools = Array.isArray(previous[i].tools)
      ? (previous[i].tools as ToolExecutionRecord[])
      : [];
    const nextTools = Array.isArray(next[i].tools) ? (next[i].tools as ToolExecutionRecord[]) : [];
    if (prevTools.length !== nextTools.length) {
      return false;
    }
    for (let j = 0; j < prevTools.length; j += 1) {
      if (
        createToolKey(prevTools[j], `${i}-${j}-prev`) !==
        createToolKey(nextTools[j], `${i}-${j}-next`)
      ) {
        return false;
      }
    }
  }
  return true;
};

const toTimestampValue = (value: Date | string | number | undefined): number | null => {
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
    const parsed = new Date(value);
    const ms = parsed.getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  return null;
};

const isSameAssistantMessage = (
  candidate: AssistantChainMessage | null,
  latest: AssistantChainMessage | null
): boolean => {
  if (!candidate || !latest) {
    return false;
  }
  if (candidate === latest) {
    return true;
  }
  const candidateTs = toTimestampValue(candidate.timestamp);
  const latestTs = toTimestampValue(latest.timestamp);
  if (candidateTs !== null && latestTs !== null) {
    return candidateTs === latestTs;
  }
  const candidateId = candidate.toolUseId || (candidate as any).id || null;
  const latestId = latest.toolUseId || (latest as any).id || null;
  if (candidateId && latestId && candidateId === latestId) {
    return true;
  }
  if (typeof candidate.content === 'string' && typeof latest.content === 'string') {
    return candidate.content === latest.content;
  }
  return false;
};

const doesExecutionMatchPendingApproval = (
  execution: ToolExecutionRecord,
  pending: SessionPausedAction | null | undefined
): boolean => {
  if (!pending || pending.status !== 'pending') {
    return false;
  }

  const executionId = typeof execution.id === 'string' ? execution.id.trim() : '';
  const pendingId = typeof pending.id === 'string' ? pending.id.trim() : '';
  if (executionId && pendingId) {
    if (
      executionId === pendingId ||
      executionId.endsWith(pendingId) ||
      pendingId.endsWith(executionId)
    ) {
      return true;
    }
  }

  const executionResolvedId = resolveToolId(execution);
  const pendingResolvedId =
    typeof pending.tool?.resolvedId === 'string'
      ? pending.tool.resolvedId.trim().toLowerCase()
      : '';
  if (pendingResolvedId && executionResolvedId === pendingResolvedId) {
    return true;
  }

  const pendingToolName =
    typeof pending.tool?.name === 'string' ? pending.tool.name.trim().toLowerCase() : '';
  const executionToolName =
    typeof execution.toolName === 'string' ? execution.toolName.trim().toLowerCase() : '';
  if (pendingToolName && executionToolName && executionToolName.includes(pendingToolName)) {
    return true;
  }

  return false;
};

const sanitizeAssistantToolAssignments = (timelineItems: ChatTimelineItem[]): void => {
  type AssistantEntry = {
    message: AssistantChainMessage;
    timestamp: number;
    timelineIndex: number;
    assistantIndex: number;
    rawTools: ToolExecutionRecord[];
  };

  const assistantEntries: AssistantEntry[] = [];
  timelineItems.forEach((item, timelineIndex) => {
    if (item.type !== 'message' || item.data?.role !== 'assistant') {
      return;
    }
    const timestamp = toTimestampValue(item.timestamp) ?? Number.NEGATIVE_INFINITY;
    const rawTools = Array.isArray(item.data?.tools)
      ? (item.data!.tools as ToolExecutionRecord[]).filter((tool): tool is ToolExecutionRecord =>
          Boolean(tool)
        )
      : [];
    assistantEntries.push({
      message: item.data as AssistantChainMessage,
      timestamp,
      timelineIndex,
      assistantIndex: -1,
      rawTools: rawTools.map(tool => tool),
    });
  });

  if (assistantEntries.length === 0) {
    return;
  }

  assistantEntries.forEach((entry, index) => {
    entry.assistantIndex = index;
  });

  const groups: AssistantEntry[][] = [];
  let currentGroup: AssistantEntry[] = [];
  assistantEntries.forEach((entry, index) => {
    const previous = assistantEntries[index - 1];
    const continuesChain =
      previous && entry.timelineIndex === previous.timelineIndex + 1 ? true : false;
    if (!continuesChain && currentGroup.length > 0) {
      groups.push(currentGroup);
      currentGroup = [];
    }
    currentGroup.push(entry);
  });
  if (currentGroup.length > 0) {
    groups.push(currentGroup);
  }

  const filterToolsForWindow = (
    tools: ToolExecutionRecord[],
    startTime: number,
    endTime: number
  ): ToolExecutionRecord[] => {
    const filtered = tools.filter(tool => {
      const hasExplicitTimestamp =
        tool?.timestamp instanceof Date ||
        typeof tool?.timestamp === 'string' ||
        typeof tool?.timestamp === 'number';
      if (!hasExplicitTimestamp) {
        return true;
      }
      const toolTime = normalizeToolTimestamp(tool);
      if (Number.isFinite(startTime) && Number.isFinite(toolTime) && toolTime < startTime) {
        return false;
      }
      if (Number.isFinite(endTime) && Number.isFinite(toolTime) && toolTime >= endTime) {
        return false;
      }
      return true;
    });
    return filtered.sort((a, b) => normalizeToolTimestamp(a) - normalizeToolTimestamp(b));
  };

  groups.forEach(groupEntries => {
    const seenKeys = new Set<string>();
    const aggregatedTools: ToolExecutionRecord[] = [];
    groupEntries.forEach(entry => {
      entry.rawTools.forEach((tool, toolIndex) => {
        const key = resolveToolExecutionKey(
          tool,
          `assistant-chain-${entry.timelineIndex}-${toolIndex}`
        );
        if (seenKeys.has(key)) {
          return;
        }
        seenKeys.add(key);
        aggregatedTools.push(tool);
      });
    });

    groupEntries.forEach((entry, entryIndex) => {
      const nextEntry = assistantEntries[entry.assistantIndex + 1];
      // For the first entry in a group, use -Infinity as startTime to include tools that precede it
      const isFirstInGroup = entryIndex === 0;
      const startTime = isFirstInGroup ? Number.NEGATIVE_INFINITY : entry.timestamp;
      const endTime = nextEntry ? nextEntry.timestamp : Number.POSITIVE_INFINITY;
      const sourceTools = entry.rawTools.length > 0 ? entry.rawTools : aggregatedTools;

      if (!sourceTools.length) {
        entry.message.tools = [];
        return;
      }

      entry.message.tools = filterToolsForWindow(sourceTools, startTime, endTime);
    });
  });
};

const collapseAssistantTimelineItems = (timelineItems: ChatTimelineItem[]): ChatTimelineItem[] => {
  if (!timelineItems || timelineItems.length === 0) {
    return timelineItems;
  }

  sanitizeAssistantToolAssignments(timelineItems);

  const collapsed: ChatTimelineItem[] = [];
  let activeAssistant: {
    startIndex: number;
    chainEntries: ChatTimelineItem[];
    rawMessages: AssistantChainMessage[];
  } | null = null;

  const updateActiveEntry = () => {
    if (!activeAssistant) {
      return;
    }
    const chainMessages = activeAssistant.rawMessages;
    if (chainMessages.length === 0) {
      return;
    }
    const latestEntry = activeAssistant.chainEntries[activeAssistant.chainEntries.length - 1];
    if (!latestEntry) {
      return;
    }

    // Sync ALL messages in rawMessages with their corresponding chainEntries
    // to ensure each message has its own tools
    // Important: We preserve each message's individual tools from when they were first added
    activeAssistant.chainEntries.forEach((entry, idx) => {
      if (idx < activeAssistant!.rawMessages.length) {
        const entryData = entry.data as AssistantChainMessage;
        const existingRaw = activeAssistant!.rawMessages[idx];
        const timestampValue =
          entryData.timestamp instanceof Date
            ? entryData.timestamp.getTime()
            : typeof entryData.timestamp === 'number'
              ? entryData.timestamp
              : Date.now();
        const normalizedTools = Array.isArray(entryData.tools)
          ? (entryData.tools as ToolExecutionRecord[]).filter((tool): tool is ToolExecutionRecord =>
              Boolean(tool)
            )
          : [];
        const orderedTools = normalizedTools.slice();
        const seen = new Set<string>();
        const dedupedTools = orderedTools.filter((tool, toolIndex) => {
          const key = resolveToolExecutionKey(
            tool,
            `assistant-chain-${idx}-${timestampValue}-${toolIndex}`
          );
          if (seen.has(key)) {
            return false;
          }
          seen.add(key);
          return true;
        });

        activeAssistant!.rawMessages[idx] = {
          ...existingRaw,
          content: entryData.content,
          attachments: entryData.attachments,
          timestamp: entryData.timestamp,
          tools: dedupedTools,
        };
      }
    });

    const chainSnapshots = activeAssistant.rawMessages.map(message => ({
      ...message,
      tools: Array.isArray(message.tools) ? [...(message.tools as ToolExecutionRecord[])] : [],
    }));
    const latestSnapshot = chainSnapshots[chainSnapshots.length - 1];
    if (!latestSnapshot) {
      return;
    }
    const decoratedMessage: AssistantMessageWithChain = {
      ...latestSnapshot,
      __assistantChain: chainSnapshots,
    };
    const aggregatedItem: ChatTimelineItem = {
      ...latestEntry,
      data: decoratedMessage,
    };
    collapsed[activeAssistant.startIndex] = aggregatedItem;
  };

  // Track consecutive user action messages for collapsing into a single user message with tools
  let activeUserAction: {
    startIndex: number;
    tools: ToolExecutionRecord[];
    firstItem: ChatTimelineItem;
  } | null = null;

  const flushUserActions = () => {
    if (!activeUserAction || activeUserAction.tools.length === 0) {
      return;
    }
    // Update the first user action item to include all aggregated tools
    const firstItem = activeUserAction.firstItem;
    const aggregatedMessage = {
      ...firstItem.data,
      tools: activeUserAction.tools,
      // Clear the content for user action messages - we'll show tools instead
      __isUserActionAggregate: true,
    };
    console.log('🔧 [flushUserActions] Aggregating user actions:', {
      toolCount: activeUserAction.tools.length,
      startIndex: activeUserAction.startIndex,
      hasAggregateFlag: aggregatedMessage.__isUserActionAggregate,
    });
    collapsed[activeUserAction.startIndex] = {
      ...firstItem,
      data: aggregatedMessage,
    };
    activeUserAction = null;
  };

  timelineItems.forEach(item => {
    // Handle user action messages - aggregate consecutive ones into a single message with tools
    if (item.type === 'message' && isUserActionMessage(item.data)) {
      const tool = userActionMessageToTool(item.data);
      if (tool) {
        if (!activeUserAction) {
          activeUserAction = {
            startIndex: collapsed.length,
            tools: [],
            firstItem: item,
          };
          // Push the first item (will be updated when flushed)
          collapsed.push(item);
        }
        activeUserAction.tools.push(tool);
        // Don't push subsequent items - they're aggregated into the first
        return;
      }
    }

    // Handle assistant messages
    if (item.type === 'message' && item.data?.role === 'assistant') {
      // Flush any pending user actions before assistant message
      flushUserActions();

      if (!activeAssistant) {
        activeAssistant = {
          startIndex: collapsed.length,
          chainEntries: [],
          rawMessages: [],
        };
        collapsed.push(item);
      }
      activeAssistant.chainEntries.push(item);
      activeAssistant.rawMessages.push(
        cloneAssistantMessageForChain(item.data as AssistantChainMessage)
      );
      updateActiveEntry();
      return;
    }

    // Handle non-assistant, non-user-action messages (regular user messages)
    if (item.type === 'message' && item.data?.role !== 'assistant') {
      // Flush any pending user actions
      flushUserActions();
      activeAssistant = null;
      collapsed.push(item);
      return;
    }

    // For other items (tools, etc.), flush user actions
    flushUserActions();
    collapsed.push(item);
  });

  // Flush any remaining user actions at the end
  flushUserActions();

  return collapsed;
};

const getToolResultText = (result: any): string | null => {
  if (!result) return null;
  if (typeof result === 'string') {
    const trimmed = result.trim();
    if (trimmed.toUpperCase() === 'PENDING_APPROVAL') {
      return null;
    }
    return result;
  }

  if (result.content && Array.isArray(result.content)) {
    const firstTextItem = result.content.find((item: any) => item.type === 'text' && item.text);
    return firstTextItem?.text || null;
  }

  if (Array.isArray(result)) {
    const firstTextItem = result.find((item: any) => item.type === 'text' && item.text);
    return firstTextItem?.text || null;
  }

  if (typeof result === 'object' && result._meta && typeof result._meta.responseText === 'string') {
    return result._meta.responseText;
  }

  return null;
};

const getToolResultContentItems = (result: any): any[] => {
  if (!result) {
    return [];
  }

  if (Array.isArray(result)) {
    return result;
  }

  if (typeof result === 'object') {
    if (Array.isArray(result.content)) {
      return result.content;
    }
    if (Array.isArray(result.result?.content)) {
      return result.result.content;
    }
  }

  return [];
};

const formatAttachmentUrl = (
  session: SessionConversation,
  attachment: SessionMessageAttachment
): string | undefined => {
  if (attachment.localUri) {
    return attachment.localUri;
  }
  const relative =
    typeof attachment.relativePath === 'string' && attachment.relativePath.trim().length > 0
      ? attachment.relativePath
          .trim()
          .replace(/^\.\/+/, '')
          .replace(/^\/+/, '')
      : undefined;
  const sessionScopedUri =
    relative && relative.length > 0
      ? `aglit-ai://session/agents/${session.agentId}/sessions/${session.id}/${relative}`
      : undefined;
  const candidates = [
    attachment.sessionAssetUri,
    sessionScopedUri,
    relative && relative.startsWith('/') ? relative : undefined,
  ];
  return resolveSessionAssetSrc(candidates);
};

const formatAttachmentSize = (bytes?: number): string | null => {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes)) {
    return null;
  }
  if (bytes <= 0) {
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

const resolveResourceLinkUri = (contentItem: any): string | undefined => {
  if (!contentItem || typeof contentItem !== 'object') {
    return undefined;
  }

  const meta = contentItem._meta ?? {};
  const candidateUris = [meta.sessionAssetUri, meta.fileUri, contentItem.uri].filter(
    (value): value is string => typeof value === 'string' && value.length > 0
  );

  for (const candidate of candidateUris) {
    const sessionAssetUrl = resolveSessionAssetSrc([candidate]);
    if (sessionAssetUrl) {
      return sessionAssetUrl;
    }

    if (candidate.startsWith('file://') || candidate.startsWith('data:')) {
      return encodeURI(candidate);
    }

    if (candidate.startsWith('http://') || candidate.startsWith('https://')) {
      return candidate;
    }
  }

  const fallbackUri = contentItem.uri;
  if (typeof fallbackUri === 'string' && fallbackUri.length > 0) {
    const assetFallback = resolveSessionAssetSrc([fallbackUri]);
    if (assetFallback) {
      return assetFallback;
    }
    if (fallbackUri.startsWith('file://') || fallbackUri.startsWith('data:')) {
      return encodeURI(fallbackUri);
    }
    return fallbackUri;
  }

  return undefined;
};

const formatSessionAssetDisplay = (
  ...candidates: Array<string | null | undefined>
): string | undefined => {
  for (const candidate of candidates) {
    if (typeof candidate !== 'string' || candidate.length === 0) {
      continue;
    }
    const resolved = convertSessionAssetUri(candidate);
    if (resolved) {
      return resolved;
    }
    if (candidate.startsWith('/')) {
      return candidate;
    }
    if (candidate.startsWith('~')) {
      continue;
    }
    return candidate;
  }
  return undefined;
};

const getToolExpandedPlainText = (
  contentItems: any[],
  fallbackText: string | null,
  rawResult: any
): string | null => {
  const segments: string[] = [];

  contentItems.forEach(item => {
    if (!item || typeof item !== 'object') {
      return;
    }

    if (item.type === 'text' && typeof item.text === 'string') {
      segments.push(item.text);
    } else if (item.type === 'json') {
      const value = item.value ?? item.data ?? item.json ?? null;
      try {
        segments.push(typeof value === 'string' ? value : JSON.stringify(value, null, 2));
      } catch {
        segments.push(String(value));
      }
    }
  });

  if (fallbackText && fallbackText.trim().length > 0) {
    segments.push(fallbackText);
  } else if (typeof rawResult === 'string' && rawResult.trim().length > 0) {
    segments.push(rawResult);
  }

  if (segments.length === 0 && rawResult && typeof rawResult === 'object') {
    try {
      return JSON.stringify(rawResult, null, 2);
    } catch {
      return String(rawResult);
    }
  }

  if (segments.length === 0) {
    return null;
  }

  return segments
    .map(segment => segment.replace(/\r\n?/g, '\n'))
    .join('\n\n')
    .trim();
};

const resolveToolId = (execution: ToolExecutionRecord): string => {
  const resolvedId =
    (typeof execution.metadata?.resolvedToolId === 'string'
      ? execution.metadata.resolvedToolId
      : '') || (typeof execution.toolName === 'string' ? execution.toolName : '');
  return resolvedId.toLowerCase();
};

const isBrowserToolExecution = (execution: ToolExecutionRecord): boolean =>
  resolveToolId(execution).includes('p1_browser_');

const TOOL_REASON_KEYS = ['x_aglit_ai_tool_reason', 'toolReason', 'reason', 'description', 'note'];

const extractReasonString = (value: unknown): string | null => {
  if (!value) return null;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  if (Array.isArray(value)) {
    const combined = value
      .map(item => (typeof item === 'string' ? item.trim() : ''))
      .filter(Boolean)
      .join(' ')
      .trim();
    return combined.length > 0 ? combined : null;
  }
  if (value && typeof value === 'object') {
    const text = (value as Record<string, unknown>).text;
    if (typeof text === 'string') {
      const trimmed = text.trim();
      return trimmed.length > 0 ? trimmed : null;
    }
  }
  return null;
};

const extractReasonFromObject = (
  source: Record<string, unknown> | null | undefined
): string | null => {
  if (!source) return null;
  for (const key of TOOL_REASON_KEYS) {
    if (key in source) {
      const text = extractReasonString(source[key]);
      if (text) return text;
    }
  }
  return null;
};

const resolveFormattedToolReason = (
  execution: ToolExecutionRecord,
  pendingToolApproval: SessionPausedAction | null
): string | null => {
  const rawArgs = execution.arguments;
  if (rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs)) {
    const fromArgs = extractReasonFromObject(rawArgs as Record<string, unknown>);
    if (fromArgs) {
      return formatToolReasonText(fromArgs);
    }
  }

  const metadata = execution.metadata as Record<string, unknown> | undefined;
  const fromMetadata = extractReasonFromObject(metadata);
  if (fromMetadata) {
    return formatToolReasonText(fromMetadata);
  }

  const fullToolData = (execution as any).fullToolData;
  const fullMetadata =
    fullToolData && typeof fullToolData === 'object'
      ? ((fullToolData as any).metadata as Record<string, unknown> | undefined)
      : undefined;
  const fromFullMetadata = extractReasonFromObject(fullMetadata);
  if (fromFullMetadata) {
    return formatToolReasonText(fromFullMetadata);
  }

  if (pendingToolApproval && doesExecutionMatchPendingApproval(execution, pendingToolApproval)) {
    const pendingArgs = pendingToolApproval.tool?.arguments;
    if (pendingArgs && typeof pendingArgs === 'object') {
      const fromPendingArgs = extractReasonFromObject(pendingArgs as Record<string, unknown>);
      if (fromPendingArgs) {
        return formatToolReasonText(fromPendingArgs);
      }
    }
    const fromMessage = extractReasonString(pendingToolApproval.message);
    if (fromMessage) {
      return formatToolReasonText(fromMessage);
    }
  }

  return null;
};

const hasMarkdown = (content: string): boolean => {
  if (typeof content !== 'string') return false;

  // Check for common markdown patterns
  const markdownPatterns = [
    /^#{1,6}\s/m, // Headers
    /\*\*[^*]+\*\*/, // Bold
    /\*[^*]+\*/, // Italic (but not just asterisks)
    /`[^`]+`/, // Inline code
    /```[\s\S]*?```/, // Code blocks
    /^\s*[-*+]\s/m, // Unordered lists
    /^\s*\d+\.\s/m, // Ordered lists
    /\[([^\]]+)\]\(([^)]+)\)/, // Links
    /!\[([^\]]*)\]\(([^)]+)\)/, // Images
    /^>\s/m, // Blockquotes
  ];

  return markdownPatterns.some(pattern => pattern.test(content));
};

const renderToolContentBlocks = (
  contentItems: any[],
  fallbackText: string | null,
  options: { markdown?: boolean } = {}
): React.JSX.Element | null => {
  const useMarkdown = options.markdown !== false;

  if (!contentItems || contentItems.length === 0) {
    if (!fallbackText) {
      return null;
    }
    const shouldRenderMarkdown = useMarkdown && hasMarkdown(fallbackText);
    return shouldRenderMarkdown ? (
      <MarkdownRenderer
        content={fallbackText}
        className="prose prose-invert prose-sm max-w-none break-words"
        enableBreaks
      />
    ) : (
      <pre className="max-h-96 whitespace-pre-wrap overflow-y-auto overflow-x-auto bg-slate-950/60 p-3 text-[11px] font-mono text-slate-200">
        {fallbackText}
      </pre>
    );
  }

  const blocks: React.JSX.Element[] = [];

  contentItems.forEach((item: any, index: number) => {
    if (!item || typeof item !== 'object') {
      return;
    }

    if (item.type === 'text' && typeof item.text === 'string') {
      const shouldRenderMarkdown = useMarkdown && hasMarkdown(item.text);
      blocks.push(
        shouldRenderMarkdown ? (
          <MarkdownRenderer
            key={`tool-content-text-${index}`}
            content={item.text}
            className="prose prose-invert prose-sm max-w-none"
            enableBreaks
          />
        ) : (
          <pre
            key={`tool-content-text-${index}`}
            className="max-h-96 whitespace-pre-wrap overflow-y-auto overflow-x-auto bg-slate-950/60 p-3 text-[11px] font-mono text-slate-200"
          >
            {item.text}
          </pre>
        )
      );
      return;
    }

    if (item.type === 'resource_link' && typeof item.uri === 'string') {
      const meta = (item as any)._meta ?? {};
      const subtype = typeof meta?.['x-type-subtype'] === 'string' ? meta['x-type-subtype'] : null;
      const displayLabel =
        typeof item.description === 'string' && item.description.trim().length > 0
          ? item.description
          : (formatSessionAssetDisplay(meta.sessionAssetUri, meta.screenshotPath, item.uri) ??
            'Screenshot');
      const resolvedUri = resolveResourceLinkUri({
        ...item,
        _meta: meta,
      });

      if (subtype === 'image') {
        if (!resolvedUri) {
          return;
        }
        const annotationMetadata = extractAnnotationMetadata(meta);
        const annotationBox = computeNormalizedAnnotationBox(annotationMetadata);
        const annotationLabel = (() => {
          if (annotationMetadata && typeof annotationMetadata.label === 'string') {
            const trimmed = annotationMetadata.label.trim();
            if (trimmed.length > 0) {
              return trimmed;
            }
          }
          return displayLabel;
        })();

        blocks.push(
          <div
            key={`tool-content-resource-link-${index}`}
            className="flex flex-col gap-2 rounded-lg border border-slate-700/60 bg-slate-950/40 p-3"
          >
            <div className="relative">
              <SecureImage
                src={resolvedUri}
                alt={displayLabel}
                referrerPolicy="no-referrer"
                className="max-h-[28rem] w-full rounded border border-slate-800 bg-slate-900 object-contain"
                loading="lazy"
              />
              {annotationBox ? (
                <div
                  className="pointer-events-none absolute border-[3px] border-amber-400/90 bg-amber-400/10 animate-pulse"
                  style={{
                    left: `${annotationBox.minX * 100}%`,
                    top: `${annotationBox.minY * 100}%`,
                    width: `${annotationBox.width * 100}%`,
                    height: `${annotationBox.height * 100}%`,
                  }}
                >
                  <span className="absolute -top-7 left-0 rounded bg-amber-400 px-2 py-0.5 text-[11px] font-semibold text-slate-900 shadow-lg">
                    {annotationLabel}
                  </span>
                </div>
              ) : null}
            </div>
            <a
              href={resolvedUri}
              className="text-[11px] text-slate-300 underline underline-offset-2 break-all"
            >
              {formatSessionAssetDisplay(meta.sessionAssetUri, meta.screenshotPath, item.uri) ||
                resolvedUri}
            </a>
          </div>
        );
        return;
      }

      blocks.push(
        <div
          key={`tool-content-resource-link-${index}`}
          className="flex flex-col gap-1 rounded-lg border border-slate-700/40 bg-slate-950/30 p-3 text-xs text-slate-300"
        >
          <span className="font-semibold">{displayLabel}</span>
          {resolvedUri ? (
            <a href={resolvedUri} className="text-blue-300 underline underline-offset-2 break-all">
              {formatSessionAssetDisplay(meta.sessionAssetUri, meta.screenshotPath, item.uri) ||
                resolvedUri}
            </a>
          ) : (
            <span className="text-slate-400 break-all">
              {formatSessionAssetDisplay(meta.sessionAssetUri, meta.screenshotPath, item.uri) ||
                item.uri}
            </span>
          )}
        </div>
      );
      return;
    }

    if (item.type === 'json') {
      const value = item.value ?? item.data ?? item.json ?? null;
      let jsonString: string;
      try {
        jsonString = typeof value === 'string' ? value : JSON.stringify(value, null, 2);
      } catch {
        jsonString = String(value);
      }

      blocks.push(
        <div
          key={`tool-content-json-${index}`}
          className="rounded-md border border-slate-700/60 bg-slate-950/40 p-3 font-mono text-xs text-slate-200"
        >
          <pre className="whitespace-pre-wrap break-words">{jsonString}</pre>
        </div>
      );
      return;
    }

    if (item.type === 'resource' && item.resource && typeof item.resource === 'object') {
      const resource = item.resource as { mimeType?: string; blob?: string; uri?: string };
      if (
        typeof resource.mimeType === 'string' &&
        resource.mimeType.startsWith('video/') &&
        typeof resource.blob === 'string'
      ) {
        const videoSrc = `data:${resource.mimeType};base64,${resource.blob}`;
        const resourceUri = convertSessionAssetUri(resource.uri) ?? resource.uri ?? undefined;
        blocks.push(
          <div key={`tool-content-video-${index}`} className="flex flex-col gap-2">
            <span className="text-xs uppercase tracking-wide text-slate-400">Recording</span>
            <video
              controls
              className="w-full rounded-lg border border-slate-700/60 bg-slate-950/40"
            >
              <source src={videoSrc} type={resource.mimeType} />
              Your browser does not support the video element.
            </video>
            {resourceUri ? (
              <a
                href={resourceUri}
                className="text-[11px] text-slate-400 underline underline-offset-2 break-all"
              >
                {resourceUri}
              </a>
            ) : null}
          </div>
        );
      }
    }
  });

  if (blocks.length === 0) {
    if (!fallbackText) {
      return null;
    }
    const shouldRenderMarkdown = useMarkdown && hasMarkdown(fallbackText);
    return shouldRenderMarkdown ? (
      <MarkdownRenderer
        content={fallbackText}
        className="prose prose-invert prose-sm max-w-none"
        enableBreaks
      />
    ) : (
      <pre className="max-h-96 whitespace-pre-wrap overflow-y-auto overflow-x-auto bg-slate-950/60 p-3 text-[11px] font-mono text-slate-200">
        {fallbackText}
      </pre>
    );
  }

  return <div className="flex flex-col gap-4">{blocks}</div>;
};

// Memoized carousel item to prevent re-renders during scroll

const MessageItem = memo(
  ({
    item,
    index: _index,
    session,
    latestAssistantMessage,
    collapsedMessages: _collapsedMessages,
    onToggleMessageCollapsed: _onToggleMessageCollapsed,
    formatTimestamp,
    onToolBadgeClick,
    pendingToolApproval,
    onOpenApprovalDialog,
    onAssistantCardClick,
    isSessionActive,
    wasSessionManuallyStopped,
    truncateToOneLine = false,
    liveStreams,
    resolveStreamById,
    agentName,
  }: {
    item: ChatTimelineItem;
    index: number;
    session: SessionConversation;
    latestAssistantMessage: SessionConversation['messages'][number] | null;
    collapsedMessages: Record<string, boolean>;
    onToggleMessageCollapsed: (key: string) => void;
    formatTimestamp: (date: Date) => string;
    onToolBadgeClick?: (tool: ToolExecutionRecord) => void;
    pendingToolApproval?: SessionPausedAction | null;
    onOpenApprovalDialog?: () => void;
    onAssistantCardClick?: (messageKey: string, message: AssistantChainMessage) => void;
    isSessionActive: boolean;
    wasSessionManuallyStopped: boolean;
    truncateToOneLine?: boolean;
    liveStreams: LiveStream[];
    resolveStreamById?: (streamId: string) => LiveStream | null;
    agentName?: string | null;
  }) => {
    const message = item.data;
    const tools = (message.tools || []) as ToolExecutionRecord[];
    const isUserMessage = message.role === 'user';
    const isAssistantMessage = message.role === 'assistant';
    const isSystemMessage = message.role === 'system';
    const isLatestAssistant = Boolean(
      isAssistantMessage && isSameAssistantMessage(message, latestAssistantMessage)
    );
    const isCardInteractive = Boolean(isAssistantMessage && onAssistantCardClick);
    const assistantMessageKey = useMemo(() => {
      if (!isAssistantMessage) {
        return null;
      }
      return buildAssistantMessageKey(message as AssistantChainMessage);
    }, [isAssistantMessage, message]);
    const rawMessageText =
      typeof message.content === 'string'
        ? message.content
        : Array.isArray(message.content)
          ? message.content
              .filter((item: any) => item && item.type === 'text' && typeof item.text === 'string')
              .map((item: any) => item.text)
              .join('\n')
          : '';
    // Strip <x_aglit_ai_pasted> tags for display (used in input pills)
    const messageText = preserveCodexMarkerText(stripPastedTags(rawMessageText));
    const isSyntheticAssistant =
      isAssistantMessage &&
      Boolean(
        ((message as any)?.metadata as Record<string, unknown> | undefined)?.synthetic === true
      );
    const assistantToolPlaceholder = isSyntheticAssistant && tools.length > 0;
    // Check if this is a user action aggregate message (user message with tools attached)
    const isUserActionAggregate =
      isUserMessage && (message as any).__isUserActionAggregate === true;
    // Extract tool reason from latest tool's arguments for placeholder text
    const latestTool = assistantToolPlaceholder ? tools[tools.length - 1] : null;
    const latestToolReason = latestTool?.arguments
      ? (latestTool.arguments as Record<string, unknown>)?.x_aglit_ai_tool_reason ||
        (latestTool.arguments as Record<string, unknown>)?.toolReason
      : null;
    const assistantToolPlaceholderText = (() => {
      if (typeof latestToolReason === 'string' && latestToolReason.trim()) {
        const text = latestToolReason.trim();
        return text.charAt(0).toUpperCase() + text.slice(1);
      }
      return 'Working with tools…';
    })();
    // Glow for tool placeholder when session is active (synthetic messages only exist during active tool execution)
    const shouldGlowToolPlaceholder = assistantToolPlaceholder && isSessionActive;
    const userLines =
      isUserMessage && typeof messageText === 'string' ? messageText.split(/\r?\n/) : [];
    const totalUserLines = userLines.length;
    const shouldScrollUser = isUserMessage && totalUserLines > 5;

    const truncatedMessageText = truncateToOneLine
      ? messageText.split('\n')[0] || messageText
      : messageText;
    const renderedContent = truncatedMessageText;
    const truncatedPlainText = decodeCodexMarkersForPlainText(truncatedMessageText);
    const hiddenUserLineCount = shouldScrollUser ? Math.max(totalUserLines - 5, 0) : 0;

    // Determine assistant message styling based on messageType and session state
    // messageType: 'thought' = LLM direct output (gradient while streaming, static otherwise)
    // messageType: 'message' = Final answer from p1_system_finalize_message (white text, no animation)
    // If messageType is not set, default to 'thought' for assistant messages
    const messageType = (message as any)?.messageType as 'thought' | 'message' | undefined;
    const isThought = isAssistantMessage && messageType !== 'message';
    const isFinalMessage = isAssistantMessage && messageType === 'message';

    // Gradient glow: Only for the latest thought while session is actively streaming
    const shouldGlow = Boolean(
      isThought && isLatestAssistant && isSessionActive && !isFinalMessage
    );

    // Thinking style (italic, slightly greyed): Previous thoughts or when session stopped
    const showAssistantThinkingStyle =
      isThought &&
      !isFinalMessage &&
      (wasSessionManuallyStopped ||
        isSyntheticAssistant ||
        (isSessionActive && !isLatestAssistant) ||
        (!isSessionActive && !shouldGlow)); // Static thoughts when session is not active

    // Final message: clean white text
    // Thought (streaming): gradient glow with italic
    // Thought (static): slightly greyed italic
    const assistantTextBaseClass = isFinalMessage
      ? 'text-white text-sm' // Final message gets clean white text
      : showAssistantThinkingStyle
        ? 'text-slate-200/85 text-sm italic'
        : 'text-slate-100 text-sm';
    const assistantTextClass = [
      assistantTextBaseClass,
      shouldGlow ? 'assistant-text-glow italic' : '',
    ]
      .filter(Boolean)
      .join(' ');
    const assistantTruncatedTextClass = assistantTextBaseClass;
    const isThinkingAssistant = isAssistantMessage && (shouldGlow || showAssistantThinkingStyle);
    const truncatedDisplayText = isThinkingAssistant
      ? stripCodexBoldWrapper(truncatedPlainText)
      : truncatedPlainText;

    // Debug logging for message styling
    if (isAssistantMessage && (shouldGlow || isFinalMessage)) {
      console.log('🎨 [MessageItem] Message styling:', {
        messageContent: messageText.substring(0, 50),
        messageType: messageType ?? 'thought (default)',
        isThought,
        isFinalMessage,
        isLatestAssistant,
        isSessionActive,
        shouldGlow,
      });
    }

    const attachments: SessionMessageAttachment[] = Array.isArray(message.attachments)
      ? (message.attachments as SessionMessageAttachment[])
      : [];
    const toolScrollContainerRef = useRef<HTMLDivElement | null>(null);
    const toolDisplayList = useMemo(() => {
      const seen = new Set<string>();
      return tools.filter((tool, toolIdx) => {
        if (!tool) {
          return false;
        }
        // Hide wrapper tools - their nested tools will appear separately
        const toolId = tool.toolId || tool.toolName;
        if (typeof toolId === 'string' && HIDDEN_WRAPPER_TOOLS.has(toolId)) {
          return false;
        }
        // For assistant messages, hide user-initiated tools (source: 'user')
        // These should only appear in user action aggregate messages
        if (isAssistantMessage) {
          const toolMeta = tool.metadata as Record<string, unknown> | undefined;
          const toolArgs = tool.arguments as Record<string, unknown> | undefined;
          const resultMeta = (tool.result as any)?._meta;

          // Check various indicators of user-initiated tools
          const isUserSource = toolMeta?.source === 'user' || toolMeta?.isUserAction === true;
          const isUserResult = resultMeta?.source === 'user';
          const isUserInitiatedArg = toolArgs?.__userInitiated === true;
          const isUserTypedReason = toolArgs?.x_aglit_ai_tool_reason === 'User typed in terminal';

          if (isUserSource || isUserResult || isUserInitiatedArg || isUserTypedReason) {
            return false;
          }
        }
        const key = resolveToolExecutionKey(
          tool,
          `${item.timestamp instanceof Date ? item.timestamp.getTime() : item.timestamp}-${toolIdx}`
        );
        if (seen.has(key)) {
          return false;
        }
        seen.add(key);
        return true;
      });
    }, [tools, item.timestamp, isAssistantMessage]);
    const previousToolCountRef = useRef<number>(toolDisplayList.length);

    useEffect(() => {
      if (!isAssistantMessage && !isUserActionAggregate) {
        previousToolCountRef.current = toolDisplayList.length;
        return;
      }
      if (toolDisplayList.length > previousToolCountRef.current) {
        const container = toolScrollContainerRef.current;
        if (container) {
          container.scrollTo({
            left: container.scrollWidth,
            behavior: previousToolCountRef.current > 0 ? 'smooth' : 'auto',
          });
        }
      }
      previousToolCountRef.current = toolDisplayList.length;
    }, [isAssistantMessage, isUserActionAggregate, toolDisplayList.length]);

    const containerClass =
      isAssistantMessage || isSystemMessage
        ? 'flex justify-start px-1 sm:px-3'
        : 'flex justify-end px-1 sm:px-3';
    const baseBubbleClass = isAssistantMessage
      ? 'w-full max-w-[720px] rounded-3xl border border-slate-800/60 bg-slate-900/70 px-4 py-4 break-words relative overflow-hidden transition-shadow'
      : 'w-full max-w-[640px] rounded-3xl border border-sky-500/25 bg-sky-500/10 px-4 py-4 break-words relative overflow-hidden';
    const bubbleClass = [
      baseBubbleClass,
      isCardInteractive
        ? 'cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/70 hover:border-sky-500/60'
        : '',
    ]
      .filter(Boolean)
      .join(' ');

    const handleAssistantClick = () => {
      if (!isCardInteractive || !onAssistantCardClick || !assistantMessageKey) {
        return;
      }
      onAssistantCardClick(assistantMessageKey, message as AssistantChainMessage);
    };

    const handleAssistantKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
      if (!isCardInteractive) {
        return;
      }
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        handleAssistantClick();
      }
    };

    const iconNode = isAssistantMessage ? (
      <Bot size={16} className="text-sky-300" />
    ) : isUserMessage ? (
      <User size={16} className="text-sky-200" />
    ) : (
      <MessageCircle size={16} className="text-slate-400" />
    );

    // Prefer the passed agentName prop over session.agentName for remote access reliability
    const labelText = isAssistantMessage ? agentName || session.agentName : 'You';

    return (
      <div className={containerClass}>
        <div
          className={bubbleClass}
          role={isCardInteractive ? 'button' : undefined}
          tabIndex={isCardInteractive ? 0 : undefined}
          onClick={isCardInteractive ? handleAssistantClick : undefined}
          onKeyDown={isCardInteractive ? handleAssistantKeyDown : undefined}
        >
          <div className="relative z-10">
            <div className="mb-2 flex items-center gap-2 text-xs uppercase tracking-wide text-slate-400">
              {iconNode}
              <span
                className={
                  isAssistantMessage
                    ? 'text-slate-200 font-semibold'
                    : isUserMessage
                      ? 'text-sky-100 font-semibold'
                      : 'text-slate-300 font-semibold'
                }
              >
                {labelText}
              </span>
              <span className="text-[11px] text-slate-500">
                {formatTimestamp(message.timestamp)}
              </span>
            </div>

            <div
              className={`relative break-words ${
                shouldScrollUser && !isUserActionAggregate
                  ? 'max-h-48 overflow-y-auto scrollbar-thin scrollbar-thumb-slate-700/40 scrollbar-track-transparent'
                  : ''
              }`}
              ref={node => {
                if (shouldScrollUser && !isUserActionAggregate && node) {
                  requestAnimationFrame(() => {
                    node.scrollTop = node.scrollHeight;
                  });
                }
              }}
            >
              {isUserActionAggregate ? (
                // User action aggregate: show placeholder text instead of content
                <div className="text-sm italic text-sky-200/80">Using tools…</div>
              ) : assistantToolPlaceholder ? (
                <div
                  className={`text-sm italic ${shouldGlowToolPlaceholder ? 'assistant-text-glow' : 'text-slate-300'}`}
                >
                  {assistantToolPlaceholderText}
                </div>
              ) : truncateToOneLine ? (
                <div
                  className={`overflow-hidden whitespace-nowrap text-clip ${
                    isAssistantMessage ? assistantTruncatedTextClass : 'text-sky-100 text-sm'
                  }`}
                >
                  {isAssistantMessage && shouldGlow ? (
                    <span className="assistant-text-glow inline-block">{truncatedDisplayText}</span>
                  ) : (
                    truncatedDisplayText
                  )}
                </div>
              ) : hasMarkdown(messageText) && !isThinkingAssistant ? (
                <MarkdownRenderer
                  content={renderedContent}
                  className={`prose prose-invert prose-xs max-w-none break-words ${
                    isAssistantMessage ? assistantTextClass : 'text-sky-100 text-sm'
                  }`}
                  enableBreaks
                />
              ) : (
                <div
                  className={`whitespace-pre-wrap break-words ${
                    isAssistantMessage ? assistantTextClass : 'text-sky-100 text-sm'
                  }`}
                >
                  {isThinkingAssistant
                    ? stripCodexBoldWrapper(decodeCodexMarkersForPlainText(truncatedMessageText))
                    : decodeCodexMarkersForPlainText(truncatedMessageText)}
                </div>
              )}
              {shouldScrollUser && hiddenUserLineCount > 0 && (
                <div className="pointer-events-none absolute inset-x-0 top-0 h-10 bg-gradient-to-b from-slate-950/80 via-slate-950/45 to-transparent" />
              )}
            </div>
            {attachments.length > 0 && (
              <div className="mt-3">
                <div className="flex items-center gap-1.5 overflow-x-auto scrollbar-thin scrollbar-thumb-slate-700/40 scrollbar-track-transparent">
                  {attachments.map(
                    (attachment: SessionMessageAttachment, attachmentIdx: number) => {
                      const href = formatAttachmentUrl(session, attachment);
                      const displayName = attachment.name || `Attachment ${attachmentIdx + 1}`;
                      const sizeLabel = formatAttachmentSize(attachment.size);
                      const metaLabel = [sizeLabel, attachment.mimeType]
                        .filter(Boolean)
                        .join(' · ');
                      const pillClass = [
                        'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs transition-colors shrink-0',
                        href
                          ? 'border-slate-600/60 bg-slate-900/50 text-slate-200 hover:border-sky-500/60 hover:text-sky-100'
                          : 'border-slate-700/70 bg-slate-800/50 text-slate-400 cursor-not-allowed',
                      ].join(' ');
                      const commonContent = (
                        <>
                          <Paperclip size={11} className="text-slate-400" />
                          <span className="font-medium">
                            {displayName.length > 24 ? `${displayName.slice(0, 21)}…` : displayName}
                          </span>
                          {metaLabel ? (
                            <span className="text-[10px] text-slate-400">{metaLabel}</span>
                          ) : null}
                        </>
                      );
                      if (href) {
                        return (
                          <a
                            key={
                              attachment.sessionAssetUri ?? attachment.relativePath ?? attachmentIdx
                            }
                            href={href}
                            target="_blank"
                            rel="noreferrer"
                            download
                            className={pillClass}
                            title={`Download ${displayName}`}
                          >
                            {commonContent}
                          </a>
                        );
                      }
                      return (
                        <span
                          key={
                            attachment.sessionAssetUri ?? attachment.relativePath ?? attachmentIdx
                          }
                          className={pillClass}
                          title={`${displayName} (unavailable)`}
                        >
                          {commonContent}
                        </span>
                      );
                    }
                  )}
                </div>
              </div>
            )}

            {(isAssistantMessage || isUserActionAggregate) && toolDisplayList.length > 0 && (
              <div className="mt-3">
                <div
                  ref={toolScrollContainerRef}
                  className="flex items-center gap-1.5 overflow-x-auto scrollbar-thin scrollbar-thumb-slate-700/40 scrollbar-track-transparent"
                >
                  {toolDisplayList.map((tool, toolIdx) => {
                    const executionKey = resolveToolExecutionKey(
                      tool,
                      `${item.timestamp instanceof Date ? item.timestamp.getTime() : 'tool'}-${toolIdx}`
                    );
                    const metadata = (tool.metadata ?? {}) as Record<string, unknown>;
                    // _meta from tool result has stream matching hints (appId, windowId)
                    const resultMeta = ((tool as Record<string, unknown>)._meta ?? {}) as Record<
                      string,
                      unknown
                    >;
                    const matchesPendingApproval = doesExecutionMatchPendingApproval(
                      tool,
                      pendingToolApproval
                    );
                    const normalizedToolId = normalizeToolIdentifier(
                      (metadata?.resolvedToolId as string) ?? tool.toolName
                    );
                    const args =
                      tool.arguments && typeof tool.arguments === 'object'
                        ? (tool.arguments as Record<string, any>)
                        : {};
                    const { stream: matchedStream } = resolveToolPreviewFrame({
                      normalizedToolId,
                      args,
                      metadata: resultMeta,
                      streams: liveStreams,
                      resolveStreamById,
                    });
                    const streamTitle = matchedStream
                      ? deriveStreamTitle(matchedStream.appName, matchedStream.windowName)
                      : null;
                    const displayName =
                      resolveToolDisplayName(tool, pendingToolApproval) ||
                      tool.displayName ||
                      tool.toolName ||
                      'Tool';
                    const pillTitle = matchesPendingApproval
                      ? 'Approval Required - Click to review'
                      : streamTitle || displayName;
                    const toolAppIcon =
                      matchedStream?.appIcon ?? resolveToolAppIcon(tool, pendingToolApproval);
                    const approvalStatus = (tool.approvalStatus ?? null) as
                      | 'pending'
                      | 'approved'
                      | 'rejected'
                      | null;
                    const metadataStatusRaw =
                      typeof metadata?.status === 'string' ? metadata.status : null;
                    const normalizedStatus = (() => {
                      if (metadataStatusRaw && typeof metadataStatusRaw === 'string') {
                        return metadataStatusRaw.toLowerCase();
                      }
                      if (typeof tool.status === 'string') {
                        return tool.status.toLowerCase();
                      }
                      return null;
                    })();
                    const fullToolData = (tool as any).fullToolData;
                    const rawResultPayload = (() => {
                      if (fullToolData && typeof fullToolData === 'object') {
                        if ('response' in fullToolData) {
                          return (fullToolData as any).response;
                        }
                        if ('result' in fullToolData) {
                          return (fullToolData as any).result;
                        }
                      }
                      return tool.result;
                    })();
                    const hasResultPayload =
                      rawResultPayload !== undefined &&
                      rawResultPayload !== null &&
                      (typeof rawResultPayload !== 'string' || rawResultPayload.trim().length > 0);
                    const isFailureStatus =
                      normalizedStatus === 'failed' ||
                      normalizedStatus === 'error' ||
                      normalizedStatus === 'cancelled' ||
                      normalizedStatus === 'rejected';
                    const isFinishedStatus =
                      normalizedStatus === 'completed' ||
                      normalizedStatus === 'succeeded' ||
                      normalizedStatus === 'finished' ||
                      normalizedStatus === 'done' ||
                      normalizedStatus === 'success' ||
                      normalizedStatus === 'ok';
                    const isError = tool.isError === true || isFailureStatus;
                    const isPendingApproval =
                      approvalStatus === 'pending' ||
                      (tool.requiresApproval === true &&
                        approvalStatus !== 'approved' &&
                        approvalStatus !== 'rejected') ||
                      (metadataStatusRaw === 'pending' && !hasResultPayload);

                    const isExecuting =
                      !isFinishedStatus &&
                      !isFailureStatus &&
                      !isError &&
                      !hasResultPayload &&
                      (metadata?.isExecuting === true ||
                        (isPendingApproval && !matchesPendingApproval) ||
                        normalizedStatus === 'running' ||
                        normalizedStatus === 'executing' ||
                        normalizedStatus === 'in_progress' ||
                        (normalizedStatus === 'pending' && !matchesPendingApproval));
                    const pillClass = [
                      'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs transition-colors shrink-0',
                      isError
                        ? 'border-red-500/60 bg-red-500/10 text-red-200'
                        : matchesPendingApproval
                          ? 'border-amber-500/60 bg-amber-500/10 text-amber-100 hover:border-amber-400/80 hover:bg-amber-500/20'
                          : isExecuting
                            ? 'border-sky-500/60 bg-sky-500/10 text-sky-100'
                            : 'border-slate-600/60 bg-slate-800/60 text-slate-200 hover:border-sky-500/60 hover:bg-slate-700/60 hover:text-sky-200',
                    ].join(' ');

                    const statusIcon = matchesPendingApproval ? (
                      <AlertTriangle className="h-3.5 w-3.5 text-amber-300" />
                    ) : isExecuting ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-sky-200" />
                    ) : isError ? (
                      <AlertCircle className="h-3.5 w-3.5 text-red-300" />
                    ) : null;
                    const leadingIcon = toolAppIcon ? (
                      <img
                        src={toolAppIcon}
                        alt=""
                        className="h-3.5 w-3.5 rounded-[3px] object-contain"
                      />
                    ) : (
                      <Wrench
                        size={11}
                        className={matchesPendingApproval ? 'text-amber-400' : 'text-slate-400'}
                      />
                    );

                    const handleToolClick = (event: MouseEvent<HTMLButtonElement>) => {
                      event.stopPropagation();
                      console.log('[Tool Click]', {
                        toolName: tool.toolName,
                        matchesPendingApproval,
                        hasCallback: !!onOpenApprovalDialog,
                        pendingToolApproval: pendingToolApproval?.id,
                        toolId: tool.id,
                      });
                      if (matchesPendingApproval && onOpenApprovalDialog) {
                        console.log('[Tool Click] Opening approval dialog');
                        onOpenApprovalDialog();
                        return;
                      }
                      onToolBadgeClick?.(tool);
                    };

                    return (
                      <button
                        key={executionKey}
                        onClick={handleToolClick}
                        className={pillClass}
                        title={pillTitle}
                      >
                        {leadingIcon}
                        <span className="font-medium">
                          {displayName.length > 20 ? `${displayName.slice(0, 20)}…` : displayName}
                        </span>
                        {statusIcon ? (
                          <span className="ml-1 flex items-center">{statusIcon}</span>
                        ) : null}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    );
  },
  (prev, next) => {
    if (prev.item === next.item && prev.session === next.session) {
      return true;
    }
    if (prev.item.type !== next.item.type) {
      return false;
    }
    const prevMessage = prev.item.data;
    const nextMessage = next.item.data;
    if (prevMessage !== nextMessage) {
      return false;
    }
    const prevKey = `${prevMessage.timestamp instanceof Date ? prevMessage.timestamp.toISOString() : prevMessage.timestamp}-${prev.index}`;
    const nextKey = `${nextMessage.timestamp instanceof Date ? nextMessage.timestamp.toISOString() : nextMessage.timestamp}-${next.index}`;
    return (
      prev.collapsedMessages[prevKey] === next.collapsedMessages[nextKey] &&
      prev.latestAssistantMessage === next.latestAssistantMessage &&
      prev.onAssistantCardClick === next.onAssistantCardClick
    );
  }
);

MessageItem.displayName = 'MessageItem';

export const ChatTimeline = memo(function ChatTimeline({
  items,
  session,
  latestAssistantMessage,
  collapsedMessages,
  onToggleMessageCollapsed,
  expandedTools,
  expandedArgs,
  onToggleToolExpanded,
  onToggleArgsExpanded,
  pendingToolApproval,
  onApproveTool,
  onRejectTool,
  approvingToolId: _approvingToolId,
  formatTimestamp,
  isStreaming,
  agentName,
  agentShortDescription: _agentShortDescription,
  examplePhrases = [],
  onExamplePhraseSelect,
  showExampleChipsInEmptyState = true,
  onToolDialogToggle,
  exampleCarouselVariant = 'default',
  isDialogOpen,
  onOpenApprovalDialog,
  onAssistantDialogOpen,
  isSessionActive,
  wasSessionManuallyStopped,
  liveStreams,
  resolveStreamById,
  isAgentModeEnabled,
  onToggleAgentMode,
  userMessageSentCounter,
  showHiddenMessages = false,
}: ChatTimelineProps) {
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const updateIsAtBottomRef = useRef<() => void>(() => {});
  const displayItems = useMemo(() => collapseAssistantTimelineItems(items), [items]);
  const previousItemCountRef = useRef(displayItems.length);
  const [isAtBottom, setIsAtBottom] = useState(true);
  const [expandedGroupTools, setExpandedGroupTools] = useState<Record<string, number | null>>({});
  const [selectedTool, setSelectedTool] = useState<ToolExecutionRecord | null>(null);
  const [assistantDialogPayload, setAssistantDialogPayload] =
    useState<AssistantChainDialogPayload | null>(null);
  const [assistantDialogTargetKey, setAssistantDialogTargetKey] = useState<string | null>(null);
  const [showRawResponse, setShowRawResponse] = useState(false);
  const assistantDialogOpenRef = useRef(false);
  const assistantDialogScrollRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const isOpen = Boolean(assistantDialogPayload);
    if (isOpen && !assistantDialogOpenRef.current) {
      onAssistantDialogOpen?.();
      // Scroll to bottom when dialog opens
      requestAnimationFrame(() => {
        if (assistantDialogScrollRef.current) {
          assistantDialogScrollRef.current.scrollTop =
            assistantDialogScrollRef.current.scrollHeight;
        }
      });
    }
    assistantDialogOpenRef.current = isOpen;
  }, [assistantDialogPayload, onAssistantDialogOpen]);
  const previousStreamingRef = useRef<boolean>(false);
  const emptyCollapsedMessagesRef = useRef<Record<string, boolean>>({});
  const noopToggleCollapsed = useCallback(() => {}, []);

  const selectedToolPreview = useMemo<ToolPreviewData | null>(() => {
    if (!selectedTool) {
      return null;
    }
    const normalizedToolId = normalizeToolIdentifier(
      ((selectedTool.metadata as Record<string, unknown>)?.resolvedToolId as string) ??
        selectedTool.toolName
    );
    if (!normalizedToolId) {
      return null;
    }
    const previewArgs =
      selectedTool.arguments && typeof selectedTool.arguments === 'object'
        ? (selectedTool.arguments as Record<string, any>)
        : {};
    // _meta from tool result has stream matching hints (appId, windowId)
    const toolMeta = (selectedTool as Record<string, unknown>)._meta;
    const previewMeta =
      toolMeta && typeof toolMeta === 'object' ? (toolMeta as Record<string, any>) : undefined;
    const { stream, frame, streamIcon } = resolveToolPreviewFrame({
      normalizedToolId,
      args: previewArgs,
      metadata: previewMeta,
      streams: liveStreams,
      resolveStreamById,
    });
    const streamLabel = stream ? deriveStreamTitle(stream.appName, stream.windowName) : null;
    const suppressed = shouldSuppressToolPreview(normalizedToolId);
    if (!stream || suppressed || !frame) {
      return {
        frameSrc: null,
        overlay: null,
        streamLabel,
        streamIcon,
        suppressed,
      };
    }
    const frameSrc = resolveSessionAssetSrc([frame.path]) ?? frame.path;
    const overlay =
      frame && isClickToolIdentifier(normalizedToolId)
        ? computeClickOverlay(previewArgs, frame)
        : null;
    return {
      frameSrc,
      overlay,
      streamLabel,
      streamIcon,
      suppressed: false,
    };
  }, [liveStreams, resolveStreamById, selectedTool]);

  const derivedAgentName = useMemo(() => {
    const fromProp = typeof agentName === 'string' ? agentName.trim() : '';
    if (fromProp) {
      return fromProp;
    }
    const sessionName =
      typeof session.agentName === 'string' && session.agentName.trim().length > 0
        ? session.agentName.trim()
        : '';
    if (sessionName) {
      return sessionName;
    }
    return 'This agent';
  }, [agentName, session.agentName]);

  const trimmedExamplePhrases = useMemo(
    () =>
      examplePhrases
        .map(phrase => (typeof phrase === 'string' ? phrase.trim() : ''))
        .filter((phrase): phrase is string => Boolean(phrase)),
    [examplePhrases]
  );

  // Show the thinking banner when session is active but no messages have arrived yet
  const showStreamingBanner = isSessionActive && !wasSessionManuallyStopped;

  const isCompactExampleCarousel = exampleCarouselVariant === 'compact';
  const examplePhraseCount = trimmedExamplePhrases.length;
  const targetVisibleCount = isCompactExampleCarousel ? 1 : 3;
  const visibleExampleCount = Math.min(
    targetVisibleCount,
    examplePhraseCount || targetVisibleCount
  );
  const [exampleOffset, setExampleOffset] = useState(0);
  const carouselIndexRef = useRef(0);

  // Track container width to switch to swipeable mode when narrow
  const exampleCarouselContainerRef = useRef<HTMLDivElement | null>(null);
  const [isNarrowWidth, setIsNarrowWidth] = useState(false);

  useEffect(() => {
    const container = exampleCarouselContainerRef.current;
    if (!container) return;

    const checkWidth = () => {
      // Switch to swipeable mode when container is less than 400px
      setIsNarrowWidth(container.offsetWidth < 400);
    };

    checkWidth();

    const resizeObserver = new ResizeObserver(checkWidth);
    resizeObserver.observe(container);

    return () => resizeObserver.disconnect();
  }, []);

  useEffect(() => {
    setExampleOffset(0);
    carouselIndexRef.current = 0;
  }, [examplePhraseCount]);

  const maxExampleOffset = useMemo(() => {
    if (examplePhraseCount <= visibleExampleCount) {
      return 0;
    }
    return Math.max(examplePhraseCount - visibleExampleCount, 0);
  }, [examplePhraseCount, visibleExampleCount]);

  const visibleExamplePhrases = useMemo<{ phrase: string | null; key: string }[]>(() => {
    if (examplePhraseCount === 0) {
      return [];
    }

    const start = Math.min(exampleOffset, maxExampleOffset);
    const end = Math.min(start + visibleExampleCount, examplePhraseCount);
    const entries: { phrase: string | null; key: string }[] = trimmedExamplePhrases
      .slice(start, end)
      .map((phrase, idx) => ({
        phrase,
        key: `${start + idx}-${phrase}`,
      }));

    if (entries.length < visibleExampleCount) {
      const placeholderStart = start + entries.length;
      for (let i = 0; i < visibleExampleCount - entries.length; i += 1) {
        entries.push({
          phrase: null,
          key: `placeholder-${placeholderStart + i}`,
        });
      }
    }

    return entries;
  }, [
    exampleOffset,
    examplePhraseCount,
    maxExampleOffset,
    trimmedExamplePhrases,
    visibleExampleCount,
  ]);

  const canStepPrev =
    examplePhraseCount > visibleExampleCount && exampleOffset > 0 && maxExampleOffset > 0;
  const canStepNext = examplePhraseCount > visibleExampleCount && exampleOffset < maxExampleOffset;

  const [compactCarouselPageIndex, setCompactCarouselPageIndex] = useState(0);
  const carouselCleanupRef = useRef<(() => void) | null>(null);

  // Calculate number of pages (groups of 3)
  const swipeablePageCount = Math.ceil(trimmedExamplePhrases.length / 3);

  // Use callback ref to set up scroll listener when element mounts
  const compactCarouselRef = useCallback(
    (node: HTMLDivElement | null) => {
      // Cleanup previous listener if any
      if (carouselCleanupRef.current) {
        carouselCleanupRef.current();
        carouselCleanupRef.current = null;
      }

      if (!node || trimmedExamplePhrases.length <= 3) {
        return;
      }

      const handleScroll = () => {
        const pages = node.children;
        if (pages.length === 0) {
          setCompactCarouselPageIndex(0);
          return;
        }

        const containerRect = node.getBoundingClientRect();
        const containerCenter = containerRect.left + containerRect.width / 2;

        let closestPageIndex = 0;
        let closestDistance = Infinity;

        for (let i = 0; i < pages.length; i++) {
          const pageRect = pages[i].getBoundingClientRect();
          const pageCenter = pageRect.left + pageRect.width / 2;
          const distance = Math.abs(pageCenter - containerCenter);

          if (distance < closestDistance) {
            closestDistance = distance;
            closestPageIndex = i;
          }
        }

        setCompactCarouselPageIndex(closestPageIndex);
      };

      // Initial calculation
      handleScroll();

      // Set up scroll listener
      node.addEventListener('scroll', handleScroll, { passive: true });

      // Store cleanup function
      carouselCleanupRef.current = () => {
        node.removeEventListener('scroll', handleScroll);
      };
    },
    [trimmedExamplePhrases.length]
  );

  // Memoize the select handler to prevent re-renders of child buttons
  const handlePhraseSelect = useCallback(
    (phrase: string) => {
      onExamplePhraseSelect?.(phrase);
    },
    [onExamplePhraseSelect]
  );

  // Handler for selecting a random phrase (dev mode only)
  const handleRandomPhraseSelect = useCallback(() => {
    if (trimmedExamplePhrases.length === 0) return;
    const randomIndex = Math.floor(Math.random() * trimmedExamplePhrases.length);
    const randomPhrase = trimmedExamplePhrases[randomIndex];
    onExamplePhraseSelect?.(randomPhrase);
  }, [trimmedExamplePhrases, onExamplePhraseSelect]);

  const isLocalDev = import.meta.env.DEV;

  const handleExamplePrev = useCallback(() => {
    if (examplePhraseCount <= visibleExampleCount) {
      return;
    }
    setExampleOffset(prev => {
      if (prev === 0) {
        return prev;
      }
      return Math.max(prev - visibleExampleCount, 0);
    });
  }, [examplePhraseCount, visibleExampleCount]);

  const handleExampleNext = useCallback(() => {
    if (examplePhraseCount <= visibleExampleCount) {
      return;
    }
    setExampleOffset(prev => {
      if (prev >= maxExampleOffset) {
        return prev;
      }
      return Math.min(prev + visibleExampleCount, maxExampleOffset);
    });
  }, [examplePhraseCount, maxExampleOffset, visibleExampleCount]);

  const handleAssistantCardClick = useCallback(
    (messageKey: string, fallbackMessage: AssistantChainMessage) => {
      if (!messageKey) {
        return;
      }
      setAssistantDialogTargetKey(messageKey);
      const targetEntry = displayItems.find(
        entry =>
          entry.type === 'message' &&
          entry.data?.role === 'assistant' &&
          buildAssistantMessageKey(entry.data as AssistantChainMessage) === messageKey
      );
      if (targetEntry) {
        const dialogChain = buildAssistantDialogChain(targetEntry.data as AssistantChainMessage);
        setAssistantDialogPayload({ messages: dialogChain });
        return;
      }
      const fallbackChain = buildAssistantDialogChain(fallbackMessage);
      setAssistantDialogPayload({ messages: fallbackChain });
    },
    [displayItems]
  );

  useEffect(() => {
    if (!assistantDialogTargetKey) {
      return;
    }
    // First try to find by exact key match
    let targetEntry = displayItems.find(
      entry =>
        entry.type === 'message' &&
        entry.data?.role === 'assistant' &&
        buildAssistantMessageKey(entry.data as AssistantChainMessage) === assistantDialogTargetKey
    );
    // If not found and session is active, use the latest assistant message
    // This handles the case where new thoughts arrive and the key changes
    if (!targetEntry && isSessionActive) {
      const assistantEntries = displayItems.filter(
        entry => entry.type === 'message' && entry.data?.role === 'assistant'
      );
      targetEntry = assistantEntries[assistantEntries.length - 1];
      // Update the target key to match the new entry
      if (targetEntry) {
        const newKey = buildAssistantMessageKey(targetEntry.data as AssistantChainMessage);
        if (newKey !== assistantDialogTargetKey) {
          setAssistantDialogTargetKey(newKey);
        }
      }
    }
    if (targetEntry) {
      const latestChain = buildAssistantDialogChain(targetEntry.data as AssistantChainMessage);
      setAssistantDialogPayload(prev => {
        if (prev && areAssistantChainsEqual(prev.messages, latestChain)) {
          return prev;
        }
        return { messages: latestChain };
      });
    }
  }, [assistantDialogTargetKey, displayItems, isSessionActive]);

  useEffect(() => {
    onToolDialogToggle?.(Boolean(selectedTool));
  }, [selectedTool, onToolDialogToggle]);

  const closeAssistantDialog = useCallback(() => {
    setAssistantDialogTargetKey(null);
    setAssistantDialogPayload(null);
  }, []);

  const scrollToTimelineEnd = useCallback(
    (behavior: 'smooth' | 'auto' = 'smooth') => {
      if (!displayItems.length) {
        return;
      }

      const container = scrollContainerRef.current;
      if (!container) {
        return;
      }

      const targetTop = container.scrollHeight - container.clientHeight;
      if (behavior === 'smooth' && typeof container.scrollTo === 'function') {
        container.scrollTo({ top: Math.max(targetTop, 0), behavior: 'smooth' });
      } else {
        container.scrollTop = Math.max(targetTop, 0);
      }
    },
    [displayItems.length]
  );

  useEffect(() => {
    if (!displayItems.length || !scrollContainerRef.current) {
      return;
    }

    const latestDisplayEntry = displayItems[displayItems.length - 1];
    const latestMessageRole =
      latestDisplayEntry.type === 'message' ? latestDisplayEntry.data?.role : null;

    if (latestMessageRole !== 'user') {
      return;
    }

    const raf = requestAnimationFrame(() => {
      setIsAtBottom(true);
      scrollToTimelineEnd('smooth');
    });

    return () => cancelAnimationFrame(raf);
  }, [displayItems, scrollToTimelineEnd]);

  useEffect(() => {
    if (!displayItems.length || !scrollContainerRef.current) {
      return;
    }

    const frameIds: number[] = [];
    let timeoutHandle: ReturnType<typeof setTimeout> | null = null;

    const scheduleScroll = (remainingFrames: number) => {
      const frameId = requestAnimationFrame(() => {
        if (!scrollContainerRef.current) {
          return;
        }

        scrollToTimelineEnd('auto');

        if (remainingFrames <= 0) {
          setIsAtBottom(true);
          return;
        }

        scheduleScroll(remainingFrames - 1);
      });

      frameIds.push(frameId);
    };

    // Run twice to catch late layout/measurement updates from streaming content
    scheduleScroll(2);

    // Fallback guard in case rAF is throttled (hidden tab, reduced motion, etc.)
    timeoutHandle = setTimeout(() => {
      if (!scrollContainerRef.current) {
        return;
      }
      scrollToTimelineEnd('auto');
      setIsAtBottom(true);
    }, 120);

    return () => {
      frameIds.forEach(id => cancelAnimationFrame(id));
      if (timeoutHandle) {
        clearTimeout(timeoutHandle);
      }
    };
  }, [displayItems.length, scrollToTimelineEnd]);

  useEffect(() => {
    if (!scrollContainerRef.current) {
      previousItemCountRef.current = displayItems.length;
      return;
    }
    if (displayItems.length > previousItemCountRef.current && isAtBottom) {
      scrollToTimelineEnd('auto');
    }
    previousItemCountRef.current = displayItems.length;
  }, [displayItems.length, isAtBottom, scrollToTimelineEnd]);

  useEffect(() => {
    if (!isAtBottom || !displayItems.length || !scrollContainerRef.current) {
      return;
    }

    const raf = requestAnimationFrame(() => {
      scrollToTimelineEnd('auto');
    });

    return () => cancelAnimationFrame(raf);
  }, [displayItems, isAtBottom, scrollToTimelineEnd]);

  useEffect(() => {
    const wasStreaming = previousStreamingRef.current;
    previousStreamingRef.current = isStreaming;

    if (!isStreaming || wasStreaming) {
      return;
    }

    if (!displayItems.length || !scrollContainerRef.current) {
      return;
    }

    const raf = requestAnimationFrame(() => {
      scrollToTimelineEnd('smooth');
      setIsAtBottom(true);
    });

    return () => cancelAnimationFrame(raf);
  }, [isStreaming, scrollToTimelineEnd]);

  // Scroll to bottom when dialog opens and has items
  useLayoutEffect(() => {
    // Scroll to bottom when dialog opens and has items
    if (!isDialogOpen || !displayItems.length || !scrollContainerRef.current) {
      return;
    }

    // Use RAF to ensure DOM is fully rendered
    const raf = requestAnimationFrame(() => {
      scrollToTimelineEnd('auto');
      setIsAtBottom(true);
    });

    return () => cancelAnimationFrame(raf);
  }, [isDialogOpen, displayItems.length, scrollToTimelineEnd]);

  // Scroll to bottom when user sends a message (triggered by counter increment)
  useEffect(() => {
    if (userMessageSentCounter === undefined || userMessageSentCounter === 0) {
      return;
    }

    if (!scrollContainerRef.current) {
      return;
    }

    // Use multiple RAF frames to ensure DOM has updated with the new message
    const raf = requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        setIsAtBottom(true);
        scrollToTimelineEnd('smooth');
      });
    });

    return () => cancelAnimationFrame(raf);
  }, [userMessageSentCounter, scrollToTimelineEnd]);

  const renderSingleTool = (
    execution: ToolExecutionRecord,
    toolKey: string,
    forceExpanded: boolean = false,
    inDialog: boolean = false
  ): React.JSX.Element | null => {
    const isToolExpanded = forceExpanded || expandedTools.has(Number(toolKey));
    const rawToolName = execution.displayName || execution.toolName || 'Unnamed tool';
    const displayToolName = rawToolName.length > 28 ? `${rawToolName.slice(0, 28)}…` : rawToolName;
    const rawArgs = execution.arguments as unknown;
    const hasDetailedArgs = (() => {
      if (rawArgs === null || rawArgs === undefined) {
        return false;
      }
      if (
        typeof rawArgs === 'string' ||
        typeof rawArgs === 'number' ||
        typeof rawArgs === 'boolean'
      ) {
        return String(rawArgs).length > 0;
      }
      if (Array.isArray(rawArgs)) {
        return rawArgs.length > 0;
      }
      if (typeof rawArgs === 'object') {
        return Object.keys(rawArgs as Record<string, unknown>).length > 0;
      }
      return false;
    })();
    const flattenedArgsLines = hasDetailedArgs ? flattenStructuredData(rawArgs, 'arguments') : [];
    const fullArgsText = flattenedArgsLines.join('\n');
    const fullToolData = (execution as any).fullToolData;
    const rawResultData =
      (fullToolData && typeof fullToolData === 'object'
        ? (fullToolData as any).response
        : undefined) ?? execution.result;
    const previewText = getToolResultText(rawResultData);
    const toolContentItems = getToolResultContentItems(rawResultData);
    const previewContentItems =
      !isToolExpanded && toolContentItems.length > 0
        ? (() => {
            for (let i = toolContentItems.length - 1; i >= 0; i -= 1) {
              const candidate = toolContentItems[i];
              if (
                candidate &&
                typeof candidate === 'object' &&
                candidate.type &&
                candidate.type !== 'text'
              ) {
                return [candidate];
              }
            }
            return [toolContentItems[toolContentItems.length - 1]];
          })()
        : toolContentItems;
    const resultPreview = previewText;
    const expandedPlainText = getToolExpandedPlainText(
      toolContentItems,
      resultPreview,
      rawResultData
    );
    const rawExpandedPayload =
      (fullToolData && typeof fullToolData === 'object' ? fullToolData : undefined) ??
      rawResultData ??
      execution.result;
    const rawExpandedText = (() => {
      if (rawExpandedPayload === null || rawExpandedPayload === undefined) {
        return null;
      }
      if (typeof rawExpandedPayload === 'string') {
        return rawExpandedPayload;
      }
      try {
        return JSON.stringify(rawExpandedPayload, null, 2);
      } catch {
        return String(rawExpandedPayload);
      }
    })();

    const formattedToolReason = resolveFormattedToolReason(execution, pendingToolApproval);
    const executionMetadata = (execution as any).metadata as Record<string, unknown> | undefined;
    const isTerminalTool = Boolean(executionMetadata?.isTerminalStream);
    const toolId = resolveToolId(execution);
    const isOpenTerminalTool = toolId.includes('open') && toolId.includes('terminal');
    const hasInteractiveTerminalSession =
      isTerminalTool &&
      typeof executionMetadata?.terminalSessionId === 'string' &&
      (executionMetadata.terminalSessionId as string).trim().length > 0;

    // Don't hide interactive terminal sessions when viewing in dialog mode
    if (hasInteractiveTerminalSession && !inDialog) {
      return null;
    }

    const terminalData = (() => {
      if (!isTerminalTool) return { command: null, output: null };

      const meta = executionMetadata?.terminal as Record<string, unknown> | undefined;
      const rawInput = meta?.rawInputDisplay || meta?.rawInput;
      const rawOutput = meta?.rawOutput || meta?.output;

      return {
        command: typeof rawInput === 'string' ? rawInput.trim() : null,
        output: typeof rawOutput === 'string' ? rawOutput.trim() : null,
      };
    })();
    const isRejected = execution.approvalStatus === 'rejected';
    const rejectionMessage = (() => {
      const result = execution.result as Record<string, unknown> | undefined;
      if (result && typeof result === 'object') {
        const errorValue = 'error' in result ? result.error : undefined;
        if (typeof errorValue === 'string' && errorValue.trim().length > 0) {
          return errorValue;
        }
      }
      const metadataMessage = (execution as any).metadata?.errorMessage;
      if (typeof metadataMessage === 'string' && metadataMessage.trim().length > 0) {
        return metadataMessage;
      }
      return undefined;
    })();

    const pendingMatches = doesExecutionMatchPendingApproval(execution, pendingToolApproval);

    // Debug logging for approval controls
    if (ENABLE_SESSION_DEBUG_LOGS) {
      sessionDebugLog(() => [
        '👤 [ChatTimeline] renderSingleTool - Approval check:',
        {
          executionId: execution.id,
          toolName: execution.toolName,
          requiresApproval: execution.requiresApproval,
          approvalStatus: execution.approvalStatus,
          pendingToolApprovalId: pendingToolApproval?.id,
          pendingToolApprovalStatus: pendingToolApproval?.status,
          pendingMatches,
          hasOnApproveTool: Boolean(onApproveTool),
          hasOnRejectTool: Boolean(onRejectTool),
          inDialog: forceExpanded,
        },
      ]);
    }

    const hasResult = (() => {
      if (isOpenTerminalTool) {
        return false;
      }
      if (previewContentItems.length > 0) {
        return true;
      }
      if (isRejected) {
        return Boolean(resultPreview || rejectionMessage);
      }
      if (resultPreview) {
        return true;
      }
      const resultValue = rawResultData ?? execution.result;
      if (typeof resultValue === 'string') {
        const trimmed = resultValue.trim();
        if (toolContentItems.length > 0) {
          return true;
        }
        return trimmed.length > 0 && trimmed.toUpperCase() !== 'PENDING_APPROVAL';
      }
      if (Array.isArray(resultValue)) {
        return resultValue.length > 0;
      }
      if (resultValue && typeof resultValue === 'object') {
        if (Array.isArray((resultValue as any).content)) {
          return (resultValue as any).content.length > 0;
        }
        return Object.keys(resultValue as Record<string, unknown>).length > 0;
      }
      return false;
    })();

    const rawExecuting = (execution as any).metadata?.isExecuting;
    const isExecutingFlag = rawExecuting === true;
    const isExecuting = Boolean(isExecutingFlag && !isRejected);
    const awaitingApproval = Boolean(
      pendingMatches || (execution.requiresApproval && execution.approvalStatus === 'pending')
    );
    const showPendingState = awaitingApproval && !isExecuting;

    const resultContainerClass = execution.isError
      ? 'border-red-500/40 bg-red-500/15'
      : 'border-slate-700/40 bg-slate-900/40';

    const containerClass = inDialog
      ? 'px-4 py-4'
      : 'rounded-2xl border border-slate-700/60 bg-slate-800/60 px-4 py-4 shadow-[0_12px_28px_rgba(15,23,42,0.25)]';

    const renderResultContent = (): React.JSX.Element => {
      if (inDialog && showRawResponse) {
        return rawExpandedText ? (
          <pre className="max-h-[16rem] overflow-x-auto overflow-y-auto whitespace-pre-wrap bg-slate-950/80 p-3 text-[11px] font-mono text-slate-100">
            {rawExpandedText}
          </pre>
        ) : (
          <span className="text-xs text-slate-500 italic">No raw result data available.</span>
        );
      }

      if (isTerminalTool && (terminalData.command || terminalData.output)) {
        return (
          <div className="space-y-2">
            {terminalData.command && (
              <div>
                <div className="text-[10px] uppercase tracking-wide text-slate-500 mb-1">Input</div>
                <pre className="whitespace-pre-wrap bg-slate-950/60 p-3 text-[11px] font-mono text-slate-300 border-l-2 border-sky-500/50">
                  <span className="text-sky-400">~ </span>
                  {terminalData.command}
                </pre>
              </div>
            )}
            {terminalData.output && (
              <div>
                <div className="text-[10px] uppercase tracking-wide text-slate-500 mb-1">
                  Output
                </div>
                <pre className="max-h-[16rem] overflow-x-auto overflow-y-auto whitespace-pre-wrap bg-slate-950/60 p-3 text-[11px] font-mono text-slate-200">
                  {terminalData.output.length > 8000
                    ? `${terminalData.output.slice(0, 8000)}\n\n... (truncated, ${((terminalData.output.length - 8000) / 1024).toFixed(1)}KB more)`
                    : terminalData.output}
                </pre>
              </div>
            )}
          </div>
        );
      }

      if (isRejected) {
        return (
          <span className="text-xs text-rose-300">
            {rejectionMessage ?? 'Tool execution was rejected by the user.'}
          </span>
        );
      }

      if (rawExpandedText) {
        return (
          <pre className="max-h-[16rem] overflow-x-auto overflow-y-auto whitespace-pre-wrap bg-slate-950/80 p-3 text-[11px] font-mono text-slate-100">
            {rawExpandedText}
          </pre>
        );
      }

      if (expandedPlainText) {
        return (
          <pre className="max-h-48 overflow-x-auto overflow-y-auto whitespace-pre-wrap bg-slate-950/80 p-3 text-[11px] font-mono text-slate-100">
            {expandedPlainText}
          </pre>
        );
      }

      return (
        <span className="text-xs text-slate-500 italic">
          No additional result content recorded.
        </span>
      );
    };

    return (
      <div className={containerClass}>
        <div className="flex flex-wrap items-center gap-2 text-xs text-slate-300">
          <Wrench size={12} className="text-slate-200" />
          <span className="font-semibold text-slate-200" title={rawToolName}>
            {displayToolName}
          </span>
          <span className="text-xs text-slate-500">{formatTimestamp(execution.timestamp)}</span>
          {execution.duration != null && (
            <>
              <span className="opacity-60">•</span>
              <span>{Math.round(execution.duration)}ms</span>
            </>
          )}
          {isRejected ? (
            <span className="ml-auto inline-flex items-center gap-1 rounded-full border border-rose-500/40 bg-rose-500/10 px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-rose-200">
              Rejected
            </span>
          ) : execution.isError ? (
            <span className="ml-auto inline-flex items-center gap-1 rounded-full border border-red-500/40 bg-red-500/10 px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-red-200">
              Error
            </span>
          ) : showPendingState ? (
            <span className="ml-auto inline-flex items-center gap-1 rounded-full border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-amber-200">
              Pending
            </span>
          ) : isExecuting ? (
            <span className="ml-auto inline-flex items-center gap-1 rounded-full border border-blue-500/40 bg-blue-500/10 px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-blue-200">
              <svg
                className="animate-spin h-3 w-3"
                xmlns="http://www.w3.org/2000/svg"
                fill="none"
                viewBox="0 0 24 24"
              >
                <circle
                  className="opacity-25"
                  cx="12"
                  cy="12"
                  r="10"
                  stroke="currentColor"
                  strokeWidth="4"
                />
                <path
                  className="opacity-75"
                  fill="currentColor"
                  d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"
                ></path>
              </svg>
              Executing
            </span>
          ) : hasResult || execution.approvalStatus === 'approved' ? (
            <span className="ml-auto inline-flex items-center gap-1 rounded-full border border-emerald-500/40 bg-emerald-500/10 px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-emerald-200">
              Done
            </span>
          ) : (
            <span className="ml-auto inline-flex items-center gap-1 rounded-full border border-slate-500/40 bg-slate-500/10 px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-slate-200">
              Pending
            </span>
          )}
        </div>

        {!inDialog && formattedToolReason && (
          <div className="mt-3 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2">
            <div className="text-[11px] font-semibold uppercase tracking-wide text-amber-700 dark:text-amber-200">
              Reason (required)
            </div>
            <p className="mt-1 whitespace-pre-wrap text-xs text-amber-700 dark:text-amber-100">
              {formattedToolReason}
            </p>
          </div>
        )}

        <div className="mt-3 rounded-lg border border-slate-700/60 bg-slate-900/60 px-3 py-2 text-xs text-slate-300">
          <div className="text-[11px] uppercase tracking-wide text-slate-400 mb-2">Arguments</div>
          {hasDetailedArgs ? (
            <pre className="whitespace-pre-wrap bg-slate-950/40 p-3 text-[11px] font-mono text-slate-200/80 max-h-60 overflow-auto">
              {fullArgsText}
            </pre>
          ) : (
            <span className="block text-[11px] text-slate-500">
              No structured arguments captured.
            </span>
          )}
        </div>

        {isExecuting ? (
          <div className="mt-3 rounded-lg border border-blue-500/40 bg-blue-500/10 px-4 py-3">
            <div className="flex items-center gap-2 text-sm text-blue-200">
              <svg
                className="animate-spin h-4 w-4"
                xmlns="http://www.w3.org/2000/svg"
                fill="none"
                viewBox="0 0 24 24"
              >
                <circle
                  className="opacity-25"
                  cx="12"
                  cy="12"
                  r="10"
                  stroke="currentColor"
                  strokeWidth="4"
                ></circle>
                <path
                  className="opacity-75"
                  fill="currentColor"
                  d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"
                ></path>
              </svg>
              <span>Executing tool in background...</span>
            </div>
          </div>
        ) : (
          hasResult &&
          !showPendingState && (
            <div className={`mt-3 rounded-lg border ${resultContainerClass}`}>
              <div className="flex items-center justify-between gap-2 px-3 py-2 border-b border-slate-700/40">
                <span
                  className={
                    execution.isError
                      ? 'text-[11px] uppercase tracking-wide text-rose-200'
                      : 'text-[11px] uppercase tracking-wide text-slate-400'
                  }
                >
                  Result
                </span>
                {inDialog && (
                  <button
                    type="button"
                    className="text-[11px] uppercase tracking-wide text-slate-400 hover:text-slate-200"
                    onClick={() => setShowRawResponse(!showRawResponse)}
                  >
                    {showRawResponse ? 'Show Markdown' : 'Show Raw'}
                  </button>
                )}
              </div>
              <div className={`px-4 py-3 ${inDialog ? 'max-h-[30vh] overflow-y-auto' : ''}`}>
                <div className="text-sm text-slate-200">{renderResultContent()}</div>
              </div>
            </div>
          )
        )}
      </div>
    );
  };

  const renderTimelineItem = (item: ChatTimelineItem, index: number): React.JSX.Element | null => {
    if (item.type === 'message') {
      // Check if this message should be truncated to one line
      const messageData = item.data as AssistantMessageWithChain;
      const isAssistant = messageData?.role === 'assistant';
      const isLastTimelineEntry = index === displayItems.length - 1;

      // Truncate if:
      // 1. Session is active AND it's the latest assistant message (streaming/running)
      // 2. But NEVER truncate finalized messages or when session is finished
      const isLatest = Boolean(
        isAssistant &&
          latestAssistantMessage &&
          isSameAssistantMessage(
            messageData as AssistantChainMessage,
            latestAssistantMessage as AssistantChainMessage
          )
      );
      // messageType === 'message' means this is the final answer from p1_system_finalize_message
      const isFinalAnswer = (messageData as any)?.messageType === 'message';
      // Truncate all assistant "thought" messages to one line in chat history
      // EXCEPT: the final answer (messageType === 'message') shows full text
      // EXCEPT: during active session, the latest streaming message expands
      // EXCEPT: when showHiddenMessages is enabled (debug mode)
      const isActivelyStreaming = isLatest && isSessionActive && isLastTimelineEntry;
      const shouldTruncate =
        isAssistant && !isFinalAnswer && !isActivelyStreaming && !showHiddenMessages;

      return (
        <MessageItem
          item={item}
          index={index}
          session={session}
          latestAssistantMessage={latestAssistantMessage}
          collapsedMessages={collapsedMessages}
          onToggleMessageCollapsed={onToggleMessageCollapsed}
          formatTimestamp={formatTimestamp}
          onToolBadgeClick={setSelectedTool}
          pendingToolApproval={pendingToolApproval}
          onOpenApprovalDialog={onOpenApprovalDialog}
          onAssistantCardClick={handleAssistantCardClick}
          isSessionActive={isSessionActive}
          wasSessionManuallyStopped={wasSessionManuallyStopped}
          truncateToOneLine={shouldTruncate}
          liveStreams={liveStreams}
          resolveStreamById={resolveStreamById}
          agentName={agentName}
        />
      );
    }

    if (item.type === 'tool-group') {
      const groupKey = `group-${index}`;
      const tools = item.data.tools as ToolExecutionRecord[];
      const expandedToolIndex = expandedGroupTools[groupKey];
      const startTime = new Date(tools[0].timestamp);
      const endTime = new Date(tools[tools.length - 1].timestamp);

      return (
        <div className="flex justify-start px-1 sm:px-3">
          <div className="w-full max-w-[640px] rounded-3xl border border-slate-700/60 bg-slate-800/60 px-4 py-4 shadow-[0_18px_42px_rgba(15,23,42,0.35)]">
            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-300 mb-3">
              <Wrench size={12} className="text-slate-200" />
              <span className="font-semibold text-slate-200">
                {tools.length} {tools.length === 1 ? 'Tool' : 'Tools'} Executed
              </span>
              <span className="text-xs text-slate-500">
                {formatTimestamp(startTime)}
                {tools.length > 1 && ` - ${formatTimestamp(endTime)}`}
              </span>
            </div>

            <ul className="space-y-1">
              {tools.map((tool, toolIdx) => {
                const toolKey = resolveToolExecutionKey(tool, `${groupKey}-${toolIdx}`);
                return (
                  <li key={toolKey}>
                    <button
                      onClick={() => {
                        setExpandedGroupTools(prev => ({
                          ...prev,
                          [groupKey]: prev[groupKey] === toolIdx ? null : toolIdx,
                        }));
                      }}
                      className="w-full text-left flex items-start gap-2 px-2 py-1.5 rounded hover:bg-slate-700/40 transition-colors group"
                    >
                      <span className="text-slate-400 group-hover:text-sky-400 transition-colors mt-0.5">
                        {expandedToolIndex === toolIdx ? '▼' : '▶'}
                      </span>
                      <span className="text-slate-200 group-hover:text-sky-300 transition-colors text-sm">
                        {tool.displayName || tool.toolName || 'Unnamed tool'}
                      </span>
                    </button>

                    {expandedToolIndex === toolIdx && (
                      <div className="ml-4 mt-2 mb-3">
                        {renderSingleTool(tool, `${groupKey}-${toolIdx}`, true)}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        </div>
      );
    }

    if (item.type === 'user_actions') {
      const actions: ToolExecutionRecord[] = Array.isArray(item.data) ? item.data : [item.data];

      const normalizeTimestamp = (value: unknown): number => {
        if (value instanceof Date) {
          return value.getTime();
        }
        if (typeof value === 'number') {
          return value;
        }
        if (typeof value === 'string') {
          const parsed = Date.parse(value);
          return Number.isNaN(parsed) ? 0 : parsed;
        }
        return 0;
      };

      const actionsWithIndex = actions.map((action, index) => ({ action, index }));
      const orderedActions = actionsWithIndex
        .map(entry => ({
          action: entry.action,
          index: entry.index,
          timestamp: normalizeTimestamp(entry.action.timestamp ?? item.timestamp ?? null) || 0,
        }))
        .sort((a, b) => {
          if (a.timestamp === b.timestamp) {
            return a.index - b.index;
          }
          return a.timestamp - b.timestamp;
        })
        .map(entry => entry.action);

      const pickString = (...values: unknown[]): string | undefined => {
        for (const value of values) {
          if (typeof value === 'string') {
            const trimmed = value.trim();
            if (trimmed.length > 0) {
              return trimmed;
            }
          }
        }
        return undefined;
      };

      const resolveActionStream = (execution: ToolExecutionRecord): LiveStream | null => {
        const args = (execution.arguments as Record<string, unknown>) ?? {};
        const metadata = (execution.metadata as Record<string, unknown>) ?? {};
        // _meta from tool result has stream matching hints (appId, windowId)
        const resultMeta =
          ((execution as Record<string, unknown>)._meta as Record<string, unknown>) ?? {};
        const candidateIds = [
          args.streamId,
          args.streamID,
          resultMeta.streamId,
          resultMeta.streamID,
          metadata.streamId,
          metadata.streamID,
          (metadata.stream as Record<string, unknown> | undefined)?.streamId,
        ];
        for (const rawId of candidateIds) {
          const streamId = toIdentifierString(rawId);
          if (!streamId) {
            continue;
          }
          const match =
            resolveStreamById?.(streamId) ??
            liveStreams.find(stream => stream.streamId === streamId);
          if (match) {
            return match;
          }
        }

        const bundleCandidates = [
          args.appId,
          resultMeta.appId,
          metadata.appId,
          metadata.appIdentifier,
        ];
        const windowCandidates = [
          args.windowId,
          resultMeta.windowId,
          metadata.windowId,
          metadata.windowIdentifier,
        ];

        const normalizedBundle =
          bundleCandidates
            .map(value => {
              const candidate = toIdentifierString(value);
              return candidate ? candidate.toLowerCase() : undefined;
            })
            .find(Boolean) ?? undefined;
        const normalizedWindow =
          windowCandidates.map(value => toIdentifierString(value)).find(Boolean) ?? undefined;

        if (normalizedBundle || normalizedWindow) {
          const match =
            liveStreams.find(stream => {
              if (normalizedBundle && stream.appId?.toLowerCase() !== normalizedBundle) {
                return false;
              }
              if (normalizedWindow && stream.windowId !== normalizedWindow) {
                return false;
              }
              return true;
            }) ?? null;
          if (match) {
            return match;
          }
        }

        return null;
      };

      const describeActionTarget = (execution: ToolExecutionRecord): string => {
        const stream = resolveActionStream(execution);
        if (stream) {
          const title = deriveStreamTitle(stream.appName, stream.windowName);
          return title && title !== 'Stream'
            ? title
            : stream.windowName || stream.appName || 'Desktop';
        }

        const args = (execution.arguments as Record<string, unknown>) ?? {};
        const metadata = (execution.metadata as Record<string, unknown>) ?? {};
        const fallbackAppName = pickString(
          metadata.appName,
          args.appName,
          metadata.appId,
          args.appId,
          metadata.appId,
          args.appId
        );
        const fallbackWindowName = pickString(
          metadata.windowTitle,
          metadata.windowName,
          args.windowTitle,
          args.windowName
        );
        const derived = deriveStreamTitle(fallbackAppName ?? null, fallbackWindowName ?? null);
        if (derived && derived !== 'Stream') {
          return derived;
        }
        if (fallbackAppName || fallbackWindowName) {
          return fallbackAppName ?? fallbackWindowName ?? 'Desktop';
        }
        return 'Desktop';
      };

      const summaryForAction = (execution: ToolExecutionRecord): string | null => {
        const toolName = execution.toolName || '';
        const canonicalToolName = canonicalizeToolIdentifier(toolName);
        const args = execution.arguments as Record<string, unknown> | undefined;

        if (canonicalToolName === 'p1_desktop_click') {
          const x = typeof args?.x === 'number' ? Math.round(args.x as number) : null;
          const y = typeof args?.y === 'number' ? Math.round(args.y as number) : null;
          const targetLabel = describeActionTarget(execution);
          if (x !== null && y !== null) {
            return `Clicked ${targetLabel} at (${x}, ${y})`;
          }
          return `Clicked ${targetLabel}`;
        }

        if (
          canonicalToolName === 'p1_desktop_type' ||
          canonicalToolName === 'p1_desktop_enter' ||
          canonicalToolName === 'p1_desktop_enter_string'
        ) {
          const text = typeof args?.text === 'string' ? (args.text as string) : '';
          const target = describeActionTarget(execution);
          if (!text) {
            return `Typed into ${target}`;
          }
          const preview = text.length > 40 ? `${text.slice(0, 37)}…` : text;
          return `Typed “${preview}” into ${target}`;
        }

        if (canonicalToolName === 'p1_desktop_scroll') {
          const direction =
            typeof args?.direction === 'string' ? (args.direction as string) : 'scroll';
          const amount =
            typeof args?.amount === 'number' ? Math.round(args.amount as number) : undefined;
          const targetLabel = describeActionTarget(execution);
          if (amount) {
            return `Scrolled ${targetLabel} ${direction} ${amount}px`;
          }
          return `Scrolled ${targetLabel} ${direction}`;
        }

        if (canonicalToolName === 'p1_desktop_move_cursor') {
          const x = typeof args?.x === 'number' ? Math.round(args.x as number) : null;
          const y = typeof args?.y === 'number' ? Math.round(args.y as number) : null;
          const targetLabel = describeActionTarget(execution);
          if (x !== null && y !== null) {
            return `Moved cursor in ${targetLabel} to (${x}, ${y})`;
          }
          return `Moved cursor in ${targetLabel}`;
        }

        return null;
      };

      return (
        <div className="flex justify-end px-1 sm:px-3">
          <div className="w-full max-w-[640px] rounded-3xl border border-sky-500/25 bg-sky-500/10 px-4 py-4">
            <div className="mb-2 flex items-center gap-2 text-xs uppercase tracking-wide text-slate-400">
              <User size={16} className="text-sky-200" />
              <span className="text-sky-100 font-semibold">You</span>
              <span className="text-[11px] text-slate-500">{formatTimestamp(item.timestamp)}</span>
            </div>
            <div className="flex items-center gap-1.5 overflow-x-auto scrollbar-thin scrollbar-thumb-slate-700/40 scrollbar-track-transparent">
              {orderedActions.map((action, actionIndex) => {
                const summary = summaryForAction(action);
                const isExecuting = (action.metadata as any)?.isExecuting === true;
                const isError = action.isError === true;
                const pillClass = [
                  'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs transition-colors shrink-0',
                  isError
                    ? 'border-red-500/60 bg-red-500/10 text-red-200'
                    : isExecuting
                      ? 'border-sky-500/60 bg-sky-500/10 text-sky-100'
                      : 'border-slate-600/60 bg-slate-800/60 text-slate-200',
                ].join(' ');
                return (
                  <button
                    key={actionIndex}
                    onClick={() => setSelectedTool(action)}
                    className={pillClass}
                    title={summary || action.toolName || 'Tool'}
                  >
                    <Wrench size={11} className="text-slate-400" />
                    <span className="font-medium">
                      {(action.displayName || action.toolName || 'Tool').slice(0, 20)}
                    </span>
                    {isExecuting && (
                      <span className="ml-1 flex items-center">
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-sky-200" />
                      </span>
                    )}
                    {isError && (
                      <span className="ml-1 flex items-center">
                        <AlertCircle className="h-3.5 w-3.5 text-red-300" />
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      );
    }

    const execution: ToolExecutionRecord = item.data;
    const isToolExpanded = expandedTools.has(index);
    const isBrowserExecution = isBrowserToolExecution(execution);
    const rawToolName = execution.displayName || execution.toolName || 'Unnamed tool';
    const displayToolName = rawToolName.length > 28 ? `${rawToolName.slice(0, 28)}…` : rawToolName;
    const rawArgs = execution.arguments as unknown;
    const hasDetailedArgs = (() => {
      if (rawArgs === null || rawArgs === undefined) {
        return false;
      }
      if (
        typeof rawArgs === 'string' ||
        typeof rawArgs === 'number' ||
        typeof rawArgs === 'boolean'
      ) {
        return String(rawArgs).length > 0;
      }
      if (Array.isArray(rawArgs)) {
        return rawArgs.length > 0;
      }
      if (typeof rawArgs === 'object') {
        return Object.keys(rawArgs as Record<string, unknown>).length > 0;
      }
      return false;
    })();
    const flattenedArgsLines = hasDetailedArgs ? flattenStructuredData(rawArgs, 'arguments') : [];
    const fullArgsText = flattenedArgsLines.join('\n');
    const isArgsExpanded = expandedArgs.has(index);
    const argsPreview = hasDetailedArgs
      ? (() => {
          let previewLines = flattenedArgsLines;
          if (previewLines.length > 5) {
            previewLines = [...previewLines.slice(0, 5), '…'];
          }
          let preview = previewLines.join('\n');
          const MAX_PREVIEW_CHARS = 360;
          if (preview.length > MAX_PREVIEW_CHARS) {
            preview = `${preview.slice(0, MAX_PREVIEW_CHARS).trimEnd()}…`;
          }
          return preview;
        })()
      : '';
    const fullToolData = (execution as any).fullToolData;
    const rawResultData =
      (fullToolData && typeof fullToolData === 'object'
        ? (fullToolData as any).response
        : undefined) ?? execution.result;
    const previewText = getToolResultText(rawResultData);
    const toolContentItems = getToolResultContentItems(rawResultData);
    const previewContentItems =
      !isToolExpanded && toolContentItems.length > 0
        ? (() => {
            for (let i = toolContentItems.length - 1; i >= 0; i -= 1) {
              const candidate = toolContentItems[i];
              if (
                candidate &&
                typeof candidate === 'object' &&
                candidate.type &&
                candidate.type !== 'text'
              ) {
                return [candidate];
              }
            }
            return [toolContentItems[toolContentItems.length - 1]];
          })()
        : toolContentItems;
    const resultPreview = previewText;
    const previewBrowserItems = isToolExpanded
      ? []
      : previewContentItems.filter(
          (contentItem: any) =>
            contentItem && typeof contentItem === 'object' && contentItem.type !== 'text'
        );
    const browserContentBlock =
      !isToolExpanded && isBrowserExecution && previewBrowserItems.length > 0
        ? renderToolContentBlocks(previewBrowserItems, null)
        : null;
    const expandedPlainText = getToolExpandedPlainText(
      toolContentItems,
      resultPreview,
      rawResultData
    );
    const rawExpandedPayload =
      (fullToolData && typeof fullToolData === 'object' ? fullToolData : undefined) ??
      rawResultData ??
      execution.result;
    const rawExpandedText = (() => {
      if (rawExpandedPayload === null || rawExpandedPayload === undefined) {
        return null;
      }
      if (typeof rawExpandedPayload === 'string') {
        return rawExpandedPayload;
      }
      try {
        return JSON.stringify(rawExpandedPayload, null, 2);
      } catch {
        return String(rawExpandedPayload);
      }
    })();
    const executionMetadata = (execution as any).metadata as Record<string, unknown> | undefined;
    const isTerminalTool = Boolean(executionMetadata?.isTerminalStream);
    const toolId = resolveToolId(execution);
    const isOpenTerminalTool = toolId.includes('open') && toolId.includes('terminal');
    const hasInteractiveTerminalSession =
      isTerminalTool &&
      typeof executionMetadata?.terminalSessionId === 'string' &&
      (executionMetadata.terminalSessionId as string).trim().length > 0;

    // Don't hide interactive terminal sessions when viewing in dialog mode
    // Note: renderTimelineItem is used in main timeline (not dialog), so inDialog = false
    const inDialog = false;
    if (hasInteractiveTerminalSession && !inDialog) {
      return null;
    }

    // Extract command and output for terminal tools
    const terminalData = (() => {
      if (!isTerminalTool) return { command: null, output: null };

      const meta = executionMetadata?.terminal as Record<string, unknown> | undefined;
      const rawInput = meta?.rawInputDisplay || meta?.rawInput;
      const rawOutput = meta?.rawOutput || meta?.output;

      return {
        command: typeof rawInput === 'string' ? rawInput.trim() : null,
        output: typeof rawOutput === 'string' ? rawOutput.trim() : null,
      };
    })();
    const isRejected = execution.approvalStatus === 'rejected';
    const rejectionMessage = (() => {
      const result = execution.result as Record<string, unknown> | undefined;
      if (result && typeof result === 'object') {
        const errorValue = 'error' in result ? result.error : undefined;
        if (typeof errorValue === 'string' && errorValue.trim().length > 0) {
          return errorValue;
        }
      }
      const metadataMessage = (execution as any).metadata?.errorMessage;
      if (typeof metadataMessage === 'string' && metadataMessage.trim().length > 0) {
        return metadataMessage;
      }
      return undefined;
    })();

    const pendingMatches = doesExecutionMatchPendingApproval(execution, pendingToolApproval);

    if (ENABLE_SESSION_DEBUG_LOGS) {
      sessionDebugLog(() => [
        '👤 [ChatTimeline] renderTimelineItem - Approval check:',
        {
          executionId: execution.id,
          toolName: execution.toolName,
          requiresApproval: execution.requiresApproval,
          approvalStatus: execution.approvalStatus,
          pendingToolApprovalId: pendingToolApproval?.id,
          pendingToolApprovalStatus: pendingToolApproval?.status,
          pendingMatches,
          hasOnApproveTool: Boolean(onApproveTool),
          hasOnRejectTool: Boolean(onRejectTool),
        },
      ]);
    }

    // Don't show result for open_terminal - the live stream shows the empty terminal
    const hasResult = (() => {
      if (isOpenTerminalTool) {
        return false;
      }
      if (previewContentItems.length > 0) {
        return true;
      }
      if (isRejected) {
        return Boolean(resultPreview || rejectionMessage);
      }
      if (resultPreview) {
        return true;
      }
      const resultValue = rawResultData ?? execution.result;
      if (typeof resultValue === 'string') {
        const trimmed = resultValue.trim();
        if (toolContentItems.length > 0) {
          return true;
        }
        return trimmed.length > 0 && trimmed.toUpperCase() !== 'PENDING_APPROVAL';
      }
      if (Array.isArray(resultValue)) {
        return resultValue.length > 0;
      }
      if (resultValue && typeof resultValue === 'object') {
        if (Array.isArray((resultValue as any).content)) {
          return (resultValue as any).content.length > 0;
        }
        return Object.keys(resultValue as Record<string, unknown>).length > 0;
      }
      return false;
    })();

    const rawExecuting = (execution as any).metadata?.isExecuting;
    const isExecutingFlag = rawExecuting === true;
    const isExecuting = Boolean(isExecutingFlag && !isRejected);
    const awaitingApproval = Boolean(
      pendingMatches || (execution.requiresApproval && execution.approvalStatus === 'pending')
    );
    const showPendingState = awaitingApproval && !isExecuting;
    const showApprovalControls = Boolean(awaitingApproval && onApproveTool && onRejectTool);

    if (ENABLE_SESSION_DEBUG_LOGS) {
      sessionDebugLog(() => [
        '🎯 [ChatTimeline] renderTimelineItem - Approval UI state:',
        {
          executionId: execution.id,
          awaitingApproval,
          showPendingState,
          showApprovalControls,
          isExecuting,
          hasResult,
        },
      ]);
    }

    const resultContainerClass = execution.isError
      ? 'border-red-500/40 bg-red-500/15'
      : 'border-slate-700/40 bg-slate-900/40';
    return (
      <div className="flex justify-start px-1 sm:px-3">
        <div className="w-full max-w-[640px] rounded-3xl border border-slate-700/60 bg-slate-800/60 px-4 py-4 shadow-[0_18px_42px_rgba(15,23,42,0.35)]">
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-300">
            <Wrench size={12} className="text-slate-200" />
            <span className="font-semibold text-slate-200" title={rawToolName}>
              {displayToolName}
            </span>
            <span className="text-xs text-slate-500">{formatTimestamp(execution.timestamp)}</span>
            {execution.duration != null && (
              <>
                <span className="opacity-60">•</span>
                <span>{Math.round(execution.duration)}ms</span>
              </>
            )}
            {isRejected ? (
              <span className="ml-auto inline-flex items-center gap-1 rounded-full border border-rose-500/40 bg-rose-500/10 px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-rose-200">
                Rejected
              </span>
            ) : execution.isError ? (
              <span className="ml-auto inline-flex items-center gap-1 rounded-full border border-red-500/40 bg-red-500/10 px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-red-200">
                Error
              </span>
            ) : showPendingState ? (
              <span className="ml-auto inline-flex items-center gap-1 rounded-full border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-amber-200">
                Pending
                <svg
                  className="h-3 w-3 animate-spin text-amber-200"
                  xmlns="http://www.w3.org/2000/svg"
                  fill="none"
                  viewBox="0 0 24 24"
                >
                  <circle
                    className="opacity-20"
                    cx="12"
                    cy="12"
                    r="10"
                    stroke="currentColor"
                    strokeWidth="4"
                  />
                  <path
                    className="opacity-80"
                    fill="currentColor"
                    d="M4 12a8 8 0 018-8v4a4 4 0 00-4 4H4z"
                  />
                </svg>
              </span>
            ) : isExecuting ? (
              <span className="ml-auto inline-flex items-center gap-1 rounded-full border border-blue-500/40 bg-blue-500/10 px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-blue-200">
                <svg
                  className="animate-spin h-3 w-3"
                  xmlns="http://www.w3.org/2000/svg"
                  fill="none"
                  viewBox="0 0 24 24"
                >
                  <circle
                    className="opacity-25"
                    cx="12"
                    cy="12"
                    r="10"
                    stroke="currentColor"
                    strokeWidth="4"
                  />
                  <path
                    className="opacity-75"
                    fill="currentColor"
                    d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"
                  ></path>
                </svg>
                Executing
              </span>
            ) : hasResult || execution.approvalStatus === 'approved' ? (
              <span className="ml-auto inline-flex items-center gap-1 rounded-full border border-emerald-500/40 bg-emerald-500/10 px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-emerald-200">
                Done
              </span>
            ) : (
              <span className="ml-auto inline-flex items-center gap-1 rounded-full border border-slate-500/40 bg-slate-500/10 px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-slate-200">
                Pending
              </span>
            )}
          </div>

          <div className="mt-3 rounded-lg border border-slate-700/60 bg-slate-900/60 px-3 py-2 text-xs text-slate-300">
            <div className="flex items-center justify-between gap-2 text-[11px] uppercase tracking-wide text-slate-400">
              <span>Arguments</span>
              {hasDetailedArgs ? (
                <button
                  type="button"
                  className="text-[11px] uppercase tracking-wide text-slate-400 hover:text-slate-200"
                  onClick={() => onToggleArgsExpanded(index)}
                >
                  {isArgsExpanded ? 'Collapse' : 'Expand'}
                </button>
              ) : null}
            </div>
            {hasDetailedArgs ? (
              isArgsExpanded ? (
                <pre className="mt-2 max-h-60 overflow-x-auto overflow-y-auto whitespace-pre-wrap bg-slate-950/40 p-3 text-[11px] font-mono text-slate-200/80">
                  {fullArgsText}
                </pre>
              ) : (
                <pre className="mt-2 whitespace-pre-wrap bg-slate-950/30 p-3 text-[11px] font-mono text-slate-200/80 overflow-x-auto">
                  {argsPreview}
                </pre>
              )
            ) : (
              <span className="mt-2 block text-[11px] text-slate-500">
                No structured arguments captured.
              </span>
            )}
          </div>

          {isExecuting ? (
            <div className="mt-3 rounded-lg border border-blue-500/40 bg-blue-500/10 px-4 py-3">
              <div className="flex items-center gap-2 text-sm text-blue-200">
                <svg
                  className="animate-spin h-4 w-4"
                  xmlns="http://www.w3.org/2000/svg"
                  fill="none"
                  viewBox="0 0 24 24"
                >
                  <circle
                    className="opacity-25"
                    cx="12"
                    cy="12"
                    r="10"
                    stroke="currentColor"
                    strokeWidth="4"
                  ></circle>
                  <path
                    className="opacity-75"
                    fill="currentColor"
                    d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"
                  ></path>
                </svg>
                <span>Executing tool in background...</span>
              </div>
            </div>
          ) : (
            hasResult &&
            !showPendingState && (
              <div className={`mt-3 rounded-lg border ${resultContainerClass}`}>
                <div className="flex items-center justify-between gap-2 border-b border-slate-700/40 px-3 py-2">
                  <span
                    className={
                      execution.isError
                        ? 'text-[11px] uppercase tracking-wide text-rose-200'
                        : 'text-[11px] uppercase tracking-wide text-slate-400'
                    }
                  >
                    Result
                  </span>
                  <button
                    type="button"
                    className="text-[11px] uppercase tracking-wide text-slate-400 hover:text-slate-200"
                    onClick={() => onToggleToolExpanded(index)}
                  >
                    {isToolExpanded ? 'Collapse' : 'Expand'}
                  </button>
                </div>
                <div className="px-4 py-3 text-sm text-slate-200">
                  {isToolExpanded ? (
                    isTerminalTool && (terminalData.command || terminalData.output) ? (
                      <div className="space-y-2">
                        {terminalData.command && (
                          <div>
                            <div className="text-[10px] uppercase tracking-wide text-slate-500 mb-1">
                              Input
                            </div>
                            <pre className="whitespace-pre-wrap bg-slate-950/60 p-3 text-[11px] font-mono text-slate-300 border-l-2 border-sky-500/50">
                              <span className="text-sky-400">~ </span>
                              {terminalData.command}
                            </pre>
                          </div>
                        )}
                        {terminalData.output && (
                          <div>
                            <div className="text-[10px] uppercase tracking-wide text-slate-500 mb-1">
                              Output
                            </div>
                            <pre className="max-h-[16rem] overflow-x-auto overflow-y-auto whitespace-pre-wrap bg-slate-950/60 p-3 text-[11px] font-mono text-slate-200">
                              {terminalData.output.length > 8000
                                ? `${terminalData.output.slice(0, 8000)}\n\n... (truncated, ${((terminalData.output.length - 8000) / 1024).toFixed(1)}KB more)`
                                : terminalData.output}
                            </pre>
                          </div>
                        )}
                      </div>
                    ) : isRejected ? (
                      <span className="text-xs text-rose-300">
                        {rejectionMessage ?? 'Tool execution was rejected by the user.'}
                      </span>
                    ) : rawExpandedText ? (
                      <pre className="max-h-[16rem] overflow-x-auto overflow-y-auto whitespace-pre-wrap bg-slate-950/80 p-3 text-[11px] font-mono text-slate-100">
                        {rawExpandedText}
                      </pre>
                    ) : expandedPlainText ? (
                      <pre className="max-h-48 overflow-x-auto overflow-y-auto whitespace-pre-wrap bg-slate-950/80 p-3 text-[11px] font-mono text-slate-100">
                        {expandedPlainText}
                      </pre>
                    ) : (
                      <span className="text-xs text-slate-500 italic">
                        No additional result content recorded.
                      </span>
                    )
                  ) : (
                    <>
                      {browserContentBlock ? (
                        browserContentBlock
                      ) : isTerminalTool && (terminalData.command || terminalData.output) ? (
                        <div className="space-y-2">
                          {terminalData.command && (
                            <div>
                              <div className="text-[10px] uppercase tracking-wide text-slate-500 mb-1">
                                Input
                              </div>
                              <pre className="whitespace-pre-wrap bg-slate-950/60 p-3 text-[11px] font-mono text-slate-300 border-l-2 border-sky-500/50">
                                <span className="text-sky-400">~ </span>
                                {terminalData.command.length > 200
                                  ? `${terminalData.command.slice(0, 200)}...`
                                  : terminalData.command}
                              </pre>
                            </div>
                          )}
                          {terminalData.output && (
                            <div>
                              <div className="text-[10px] uppercase tracking-wide text-slate-500 mb-1">
                                Output
                              </div>
                              <pre className="max-h-[200px] overflow-y-auto whitespace-pre-wrap bg-slate-950/60 p-3 text-[11px] font-mono text-slate-200">
                                {terminalData.output.length > 400
                                  ? `${terminalData.output.slice(0, 400)}...`
                                  : terminalData.output}
                              </pre>
                            </div>
                          )}
                        </div>
                      ) : resultPreview ? (
                        hasMarkdown(resultPreview) ? (
                          <MarkdownRenderer
                            content={
                              resultPreview.length > 360
                                ? `${resultPreview.slice(0, 360)}…`
                                : resultPreview
                            }
                            className={`prose prose-invert prose-sm max-w-none ${
                              execution.isError ? 'text-rose-200' : ''
                            }`}
                            enableBreaks
                          />
                        ) : (
                          <pre className="max-h-96 whitespace-pre-wrap overflow-y-auto overflow-x-auto bg-slate-950/60 p-3 text-[11px] font-mono text-slate-200">
                            {resultPreview.length > 360
                              ? `${resultPreview.slice(0, 360)}…`
                              : resultPreview}
                          </pre>
                        )
                      ) : isRejected ? (
                        <span className="text-rose-300 font-semibold">
                          {rejectionMessage
                            ? rejectionMessage.length > 360
                              ? `${rejectionMessage.slice(0, 360)}…`
                              : rejectionMessage
                            : 'Rejected'}
                        </span>
                      ) : (
                        <span className="text-slate-400 italic">No text result returned.</span>
                      )}
                    </>
                  )}
                </div>
              </div>
            )
          )}
        </div>
      </div>
    );
  };

  const attachScrollContainer = useCallback((node: HTMLDivElement | null) => {
    if (scrollContainerRef.current === node) {
      return;
    }

    if (scrollContainerRef.current && updateIsAtBottomRef.current) {
      scrollContainerRef.current.removeEventListener('scroll', updateIsAtBottomRef.current);
    }

    scrollContainerRef.current = node;

    if (!node) {
      return;
    }

    const handleScroll = () => {
      const threshold = 200;
      const distanceFromBottom = node.scrollHeight - node.scrollTop - node.clientHeight;
      setIsAtBottom(distanceFromBottom <= threshold);
    };

    updateIsAtBottomRef.current = handleScroll;
    node.addEventListener('scroll', handleScroll, { passive: true } as EventListenerOptions);

    requestAnimationFrame(() => {
      handleScroll();
    });
  }, []);

  useEffect(() => {
    return () => {
      if (scrollContainerRef.current && updateIsAtBottomRef.current) {
        scrollContainerRef.current.removeEventListener('scroll', updateIsAtBottomRef.current);
      }
    };
  }, []);

  const renderedItems = useMemo(() => {
    return displayItems.map((item, index) => {
      const timestampKey =
        item.timestamp instanceof Date ? item.timestamp.getTime() : item.timestamp;
      const keyPrefix = item.type === 'message' ? 'message' : 'tool';
      const key = `${keyPrefix}-${session.id}-${index}-${timestampKey}`;

      return (
        <div key={key} className="pb-4 last:pb-0">
          {renderTimelineItem(item, index)}
        </div>
      );
    });
  }, [displayItems, session.id, renderTimelineItem]);

  if (displayItems.length === 0) {
    // Show pending approval banner instead of thinking banner when there's a pending tool (regardless of streaming state)
    const pendingApprovalBanner =
      pendingToolApproval && onOpenApprovalDialog ? (
        <div className="mt-6 flex w-full justify-start px-1 sm:px-3">
          <div className="w-full max-w-[720px] flex items-center gap-3 rounded-xl border border-blue-400/40 bg-slate-900/95 px-4 py-3 shadow-lg">
            <div>
              <p className="text-sm font-semibold text-white">Tool approval pending</p>
              <p className="text-xs text-slate-300/80">Review the request to approve or reject.</p>
            </div>
            <button
              type="button"
              className="ml-auto rounded-lg border border-sky-400/50 bg-sky-500/20 px-3 py-1.5 text-xs font-semibold text-sky-100 hover:bg-sky-500/30"
              onClick={onOpenApprovalDialog}
            >
              Review
            </button>
          </div>
        </div>
      ) : null;

    const thinkingBanner =
      showStreamingBanner && !pendingToolApproval ? (
        <div className="mt-6 flex w-full justify-start px-1 sm:px-3">
          <div className="w-full max-w-[720px] rounded-3xl border border-slate-800/70 bg-slate-900/80 px-4 py-5 shadow-[0_18px_42px_rgba(15,23,42,0.55)]">
            <div className="flex items-center gap-2 text-xs uppercase tracking-wide text-slate-200/90">
              <Bot size={14} className="text-emerald-400" />
              <span className="text-xs font-semibold uppercase text-emerald-300">
                {derivedAgentName}
              </span>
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
      ) : null;

    // Use swipeable mode when narrow OR when compact variant is explicitly set
    const useSwipeableCarousel = isNarrowWidth || isCompactExampleCarousel;

    return (
      <div className="flex flex-1 min-h-0 w-full flex-col items-center justify-center gap-4 overflow-y-auto overscroll-contain px-4 py-6 text-center text-slate-300 sm:px-6">
        {showExampleChipsInEmptyState && trimmedExamplePhrases.length > 0 ? (
          <div
            ref={exampleCarouselContainerRef}
            className="mt-4 w-full max-w-2xl px-2 sm:px-0 mx-auto"
          >
            {/* Dev mode: random phrase selector */}
            {isLocalDev && trimmedExamplePhrases.length > 0 ? (
              <button
                type="button"
                onClick={handleRandomPhraseSelect}
                className="mb-3 w-full rounded-lg border border-amber-500/50 bg-amber-950/30 px-4 py-2 text-sm font-medium text-amber-300 hover:border-amber-400 hover:bg-amber-900/40"
              >
                Select random phrase (Local Dev)
              </button>
            ) : null}

            {useSwipeableCarousel ? (
              /* Swipeable horizontal carousel with dots - used when narrow or compact */
              /* Each "page" shows 3 phrases stacked vertically (rows) */
              <>
                <div
                  ref={compactCarouselRef}
                  className="flex w-full gap-4 overflow-x-auto px-1 py-1 [contain:content] snap-x snap-mandatory scroll-smooth scrollbar-hide"
                  role="group"
                  aria-label="Example phrases carousel"
                >
                  {Array.from({ length: swipeablePageCount }, (_, pageIndex) => {
                    const startIdx = pageIndex * 3;
                    const pageItems = trimmedExamplePhrases.slice(startIdx, startIdx + 3);
                    return (
                      <div
                        key={pageIndex}
                        className="flex w-full shrink-0 snap-center flex-col gap-2"
                      >
                        {pageItems.map((phrase, idx) => (
                          <button
                            key={`${startIdx + idx}-${phrase}`}
                            type="button"
                            onClick={() => handlePhraseSelect(phrase)}
                            className="w-full rounded-lg border border-sky-400/40 bg-slate-900/80 px-4 py-2 text-sm font-medium text-sky-200 hover:border-sky-300 hover:bg-slate-800/80 whitespace-normal break-words text-left"
                          >
                            "{phrase}"
                          </button>
                        ))}
                      </div>
                    );
                  })}
                </div>

                {/* Dot indicators and swipe hint - only show when more than 3 phrases (more than 1 page) */}
                {swipeablePageCount > 1 ? (
                  <div className="mt-3 flex flex-col items-center gap-1.5">
                    <div
                      className="flex items-center gap-1.5"
                      role="tablist"
                      aria-label="Carousel indicators"
                    >
                      {Array.from({ length: swipeablePageCount }, (_, index) => (
                        <span
                          key={index}
                          role="tab"
                          aria-selected={index === compactCarouselPageIndex}
                          className={`h-2 w-2 rounded-full transition-all duration-200 ${
                            index === compactCarouselPageIndex
                              ? 'bg-sky-400 w-2.5 h-2.5'
                              : 'bg-slate-600'
                          }`}
                        />
                      ))}
                    </div>
                    <span className="text-xs text-slate-500">Swipe to view more</span>
                  </div>
                ) : null}
              </>
            ) : (
              /* Default vertical layout with arrow buttons - used when wide enough */
              <div className="flex w-full items-center justify-center gap-3">
                {trimmedExamplePhrases.length > visibleExampleCount ? (
                  <button
                    type="button"
                    onClick={handleExamplePrev}
                    disabled={!canStepPrev}
                    aria-disabled={!canStepPrev}
                    className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-sky-400/40 bg-slate-900/70 text-sky-200 transition hover:border-sky-300 hover:bg-slate-800/80 disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:border-sky-400/40 disabled:hover:bg-slate-900/70"
                    aria-label="Previous example phrases"
                  >
                    <ChevronLeft className="h-4 w-4" />
                  </button>
                ) : null}

                <div
                  className="flex flex-1 flex-col items-center gap-2"
                  style={{ minHeight: `${visibleExampleCount * 44}px` }}
                >
                  {visibleExamplePhrases.map(({ phrase, key }) =>
                    phrase ? (
                      <button
                        key={key}
                        type="button"
                        onClick={() => onExamplePhraseSelect?.(phrase)}
                        className="w-full rounded-lg border border-sky-400/40 bg-slate-900/70 px-4 py-2 text-sm font-medium text-sky-200 transition-colors hover:border-sky-300 hover:bg-slate-800/80 whitespace-normal break-words"
                      >
                        "{phrase}"
                      </button>
                    ) : (
                      <span
                        key={key}
                        className="invisible w-full rounded-lg border border-transparent px-4 py-2"
                        aria-hidden="true"
                      />
                    )
                  )}
                </div>

                {trimmedExamplePhrases.length > visibleExampleCount ? (
                  <button
                    type="button"
                    onClick={handleExampleNext}
                    disabled={!canStepNext}
                    aria-disabled={!canStepNext}
                    className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-sky-400/40 bg-slate-900/70 text-sky-200 transition hover:border-sky-300 hover:bg-slate-800/80 disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:border-sky-400/40 disabled:hover:bg-slate-900/70"
                    aria-label="Next example phrases"
                  >
                    <ChevronRight className="h-4 w-4" />
                  </button>
                ) : null}
              </div>
            )}
          </div>
        ) : null}
        {pendingApprovalBanner || thinkingBanner}
      </div>
    );
  }

  // Show pending approval banner at bottom when there's a pending tool (regardless of streaming state)
  const pendingApprovalBannerElement =
    pendingToolApproval && onOpenApprovalDialog ? (
      <div className="mt-4 flex w-full justify-start px-1 sm:px-3 pb-4">
        <div className="w-full max-w-[720px] flex items-center gap-3 rounded-xl border border-blue-400/40 bg-slate-900/95 px-4 py-3 shadow-lg">
          <div>
            <p className="text-sm font-semibold text-white">Tool approval pending</p>
            <p className="text-xs text-slate-300/80">Review the request to approve or reject.</p>
          </div>
          <button
            type="button"
            className="ml-auto rounded-lg border border-sky-400/50 bg-sky-500/20 px-3 py-1.5 text-xs font-semibold text-sky-100 hover:bg-sky-500/30"
            onClick={onOpenApprovalDialog}
          >
            Review
          </button>
        </div>
      </div>
    ) : null;

  // Thinking banner shown at bottom of timeline when session is active (only when no pending approval)
  const thinkingBannerElement =
    showStreamingBanner && !pendingToolApproval ? (
      <div className="mt-4 flex w-full justify-start px-1 sm:px-3 pb-4">
        <div className="w-full max-w-[720px] rounded-3xl border border-slate-800/70 bg-slate-900/80 px-4 py-5 shadow-[0_18px_42px_rgba(15,23,42,0.55)]">
          <div className="flex items-center gap-2 text-xs uppercase tracking-wide text-slate-200/90">
            <Bot size={14} className="text-emerald-400" />
            <span className="text-xs font-semibold uppercase text-emerald-300">
              {derivedAgentName}
            </span>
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
    ) : null;

  return (
    <Fragment>
      <div
        ref={attachScrollContainer}
        className="session-timeline-virtuoso h-full w-full overflow-y-auto"
      >
        <div className="flex flex-col">
          {renderedItems}
          {pendingApprovalBannerElement || thinkingBannerElement}
        </div>
      </div>

      {/* Assistant Chain Dialog */}
      {assistantDialogPayload && (
        <Dialog
          isOpen={true}
          onClose={closeAssistantDialog}
          title="Assistant reasoning"
          maxWidth="4xl"
          showCloseButton={true}
        >
          <div
            ref={assistantDialogScrollRef}
            className="flex max-h-[70vh] flex-col gap-4 overflow-y-auto pr-1"
          >
            {assistantDialogPayload.messages.map((chainMessage, chainIndex) => {
              const messageContent =
                typeof chainMessage.content === 'string' ? chainMessage.content.trim() : '';
              const tools = (chainMessage.tools || []) as ToolExecutionRecord[];
              const hasContent = messageContent.length > 0;
              const hasTools = tools.length > 0;

              // If message has no content but has tools, show each tool with its reason
              if (!hasContent && hasTools) {
                return (
                  <div key={`assistant-chain-tools-${chainIndex}`} className="pb-4 last:pb-0">
                    <div className="flex flex-col gap-2">
                      {tools.map((tool, toolIdx) => {
                        const toolReason =
                          (tool.arguments as Record<string, unknown>)?.x_aglit_ai_tool_reason ||
                          (tool.arguments as Record<string, unknown>)?.toolReason ||
                          (tool.arguments as Record<string, unknown>)?.reason ||
                          (tool.arguments as Record<string, unknown>)?.description;
                        const reasonText =
                          typeof toolReason === 'string' && toolReason.trim()
                            ? toolReason.trim()
                            : `Using ${tool.toolName || 'tool'}`;
                        const displayText =
                          reasonText.charAt(0).toUpperCase() + reasonText.slice(1);

                        return (
                          <div
                            key={`tool-reason-${chainIndex}-${toolIdx}`}
                            className="flex items-start gap-2 rounded-lg bg-slate-800/40 px-3 py-2"
                          >
                            <div className="flex-1">
                              <p className="text-sm text-slate-300">{displayText}</p>
                              <button
                                type="button"
                                onClick={() => setSelectedTool(tool)}
                                className="mt-1 text-xs text-blue-400 hover:text-blue-300 hover:underline"
                              >
                                {tool.toolName || 'View tool'}
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                );
              }

              const chainItem: ChatTimelineItem = {
                type: 'message',
                timestamp:
                  chainMessage.timestamp instanceof Date
                    ? chainMessage.timestamp
                    : new Date(chainMessage.timestamp),
                data: chainMessage,
              };
              const chainKey = `${chainIndex}-${
                chainItem.timestamp instanceof Date
                  ? chainItem.timestamp.getTime()
                  : chainItem.timestamp
              }`;
              const isLastMessage = chainIndex === assistantDialogPayload.messages.length - 1;
              const isLatestInChain = isLastMessage && isSessionActive;

              // In the dialog, never truncate - always show full content
              return (
                <div key={`assistant-chain-${chainKey}`} className="pb-4 last:pb-0">
                  <MessageItem
                    item={chainItem}
                    index={chainIndex}
                    session={session}
                    latestAssistantMessage={isLatestInChain ? chainMessage : null}
                    collapsedMessages={emptyCollapsedMessagesRef.current}
                    onToggleMessageCollapsed={noopToggleCollapsed}
                    formatTimestamp={formatTimestamp}
                    onToolBadgeClick={setSelectedTool}
                    pendingToolApproval={pendingToolApproval}
                    onOpenApprovalDialog={onOpenApprovalDialog}
                    onAssistantCardClick={undefined}
                    isSessionActive={isSessionActive}
                    wasSessionManuallyStopped={wasSessionManuallyStopped}
                    truncateToOneLine={false}
                    liveStreams={liveStreams}
                    resolveStreamById={resolveStreamById}
                  />
                </div>
              );
            })}
          </div>
        </Dialog>
      )}

      {/* Tool Detail Dialog */}
      {selectedTool && (
        <ToolDetailDialog
          execution={selectedTool}
          onClose={() => {
            setSelectedTool(null);
            setShowRawResponse(false);
          }}
          toolReason={resolveFormattedToolReason(selectedTool, pendingToolApproval)}
          streamPreview={
            selectedToolPreview && !selectedToolPreview.suppressed
              ? {
                  frameSrc: selectedToolPreview.frameSrc,
                  overlay: selectedToolPreview.overlay,
                  streamLabel: selectedToolPreview.streamLabel,
                  streamIcon: selectedToolPreview.streamIcon,
                }
              : null
          }
          formatTimestamp={formatTimestamp}
          isAgentModeEnabled={isAgentModeEnabled}
          onToggleAgentMode={onToggleAgentMode}
        />
      )}
    </Fragment>
  );
});

import { useTypedTranslation } from '@/i18n';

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
  AgentSecurityConfig,
  ExtendedJSONSchema,
  LiveStream,
  SessionConversation,
  SessionMessageAttachment,
  SessionPausedAction,
  SessionTodoProof,
  TerminalFrame,
  ToolAnnotation,
  ToolExecutionRecord,
  VisualFrame,
} from '@aglit-ai/types';
import {
  ALWAYS_ENABLED_TOOL_IDS,
  AVATAR_MODELS,
  DEFAULT_NEW_AGENT_VOICE_ID,
  deriveStreamTitle,
  getAvatarModel,
  getToolSchema,
  normalizeLanguageCode,
  normalizeProviderInput,
  providerDisplayLabel,
  resolveToolIcon,
} from '@aglit-ai/types';
import {
  ChevronDown,
  GripVertical,
  Maximize2,
  Mic,
  MicOff,
  Monitor,
  Terminal as TerminalIcon,
  X,
} from 'lucide-react';

import { systemTools } from '../../../generated/tool-client';
import { useAudioRecorder } from '../../../hooks/useAudioRecorder';
import { useIntervalRotation } from '../../../hooks/useIntervalRotation';
import { useToast } from '../../../hooks/useToast';
import { executeTool } from '../../../hooks/useToolsAPI';
import { useAllTools } from '../../../hooks/useUser';
import { useVoicePlayback } from '../../../hooks/useVoicePlayback';
import {
  deriveStreamTargetHints,
  findStreamForToolPreview,
  getStreamTitle,
  useLiveStreamStore,
} from '../../../stores/liveStreamStore';
import { usePageStore } from '../../../stores/pageStore';
import { useProviderSettingsStore } from '../../../stores/providerSettingsStore';
import { useSessionHistoryStore } from '../../../stores/sessionHistoryStore';
import { useSessionStreamingStore } from '../../../stores/sessionStreamingStore';
import type { ApiAgent } from '../../../types/api';
import type { MCPTool } from '../../../types/toolTypes';
import { getAssetPath } from '../../../utils/assets';
import {
  ENABLE_SESSION_DEBUG_LOGS,
  ENABLE_VOICE_SERVER_LOOP,
  sessionDebugLog,
} from '../../../utils/debugFlags';
import { usePerformanceMonitor } from '../../../utils/performanceMonitor';
import {
  getDefaultModelForProvider,
  getDefaultVisionModelForProvider,
} from '../../../utils/providerSettings';
import { resolveSessionAssetSrc } from '../../../utils/sessionAssetUtils';
import { useWhyDidYouUpdate } from '../../../utils/useWhyDidYouUpdate';
import { Dialog } from '../../Dialog';
import { DocsExamples } from '../../docs/DocsExamples';
import { fetchArrayBufferWithSignedHeaders } from '../../shared/SecureMedia';
import { AppPickerDialog, type CapturedScreenshot } from '../AppPickerDialog';
import AssistantReasoningDialog from '../AssistantReasoningDialog';
import { ChatPublishDialog } from '../ChatPublishDialog';
import { stripPastedTags } from '../PastedContentInput';
import { ToolDetailDialog } from '../ToolDetailDialog';
import { getStoredAudioDevice, storeAudioDevice } from '../VoiceWaveButton';
import { LiveStreamDock } from '../live-stream/LiveStreamDock';
import { LiveStreamWindow } from '../live-stream/LiveStreamWindow';
import { ChatInputPanel } from '../shared/ChatInputPanel';
import {
  type AssistantChainMessage,
  TextChatTimeline,
  type TextChatTimelineItem,
  areAssistantChainsEqual,
  buildAssistantDialogChain,
  buildAssistantMessageKey,
  collapseAssistantTimelineItems,
} from '../text/TextChatTimeline';
import { normalizeToolIdentifier } from '../toolIdentifiers';
import { VoiceChatContainer, preloadVRM } from '../voice';
import { ChatDialogHeader } from './ChatDialogHeader';
import {
  type ChatConfigSection,
  ChatSessionSettingsDialog,
  type ChatSessionSettingsTab,
  type ProfileSecurityData,
} from './ChatSessionSettingsDialog';
import type { ChatDialogProps } from './types';
import type { AttachmentPayload } from './useChatDialogController';
import { dedupeToolExecutions, useChatDialogController } from './useChatDialogController';

const ENABLE_CHAT_DIALOG_STREAM_DEBUG_LOGS = false;

const chatDialogStreamLog = (...args: unknown[]): void => {
  if (ENABLE_CHAT_DIALOG_STREAM_DEBUG_LOGS) {
    console.log(...args);
  }
};

const clampNumber = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value));

type PendingAttachmentState = SessionMessageAttachment & {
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
  // Check metadata.source
  const directSource = (execution.metadata as Record<string, unknown> | undefined)?.source;
  if (typeof directSource === 'string' && directSource.toLowerCase() === 'user') {
    return true;
  }
  // Check result._meta.source
  const resultMeta = (execution.result as any)?._meta;
  const resultSource =
    resultMeta && typeof resultMeta.source === 'string' ? resultMeta.source : undefined;
  if (resultSource && resultSource.toLowerCase() === 'user') {
    return true;
  }
  // Check fullToolData.response._meta.source
  const fullToolData = (execution as any).fullToolData;
  const responseMeta =
    fullToolData && typeof fullToolData === 'object'
      ? (fullToolData.response?._meta as Record<string, unknown> | undefined)
      : undefined;
  const nestedSource =
    responseMeta && typeof responseMeta.source === 'string' ? responseMeta.source : undefined;
  if (typeof nestedSource === 'string' && nestedSource.toLowerCase() === 'user') {
    return true;
  }
  // Check arguments.__userInitiated (set by frontend when user types in terminal)
  const args = execution.arguments as Record<string, unknown> | undefined;
  if (args?.__userInitiated === true) {
    return true;
  }
  // Check for "User typed in terminal" reason
  if (args?.x_aglit_tool_reason === 'User typed in terminal') {
    return true;
  }
  return false;
};

const MAX_FOLLOW_UP_SUGGESTIONS = 6;
const FINALIZE_TOOL_ID = 'p1_system_finalize_message';

const TRUNCATION_MARKER = '... [Output truncated';

const CHAT_INPUT_PLACEHOLDER_HINTS: readonly string[] = ['Aa'];

const stripTruncationNotice = (value: string): string => {
  if (typeof value !== 'string') {
    return '';
  }
  const markerIndex = value.indexOf(TRUNCATION_MARKER);
  if (markerIndex === -1) {
    return value;
  }
  return value.slice(0, markerIndex).trimEnd();
};

const toTimestamp = (value: unknown): number | null => {
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    return Number.isNaN(parsed) ? null : parsed;
  }
  return null;
};

const resolveStreamEntryRecency = (entry: LiveStream): number => {
  // Priority 1: Use latestAnnotationTimestamp (last tool activity time)
  if (
    typeof entry.latestAnnotationTimestamp === 'number' &&
    Number.isFinite(entry.latestAnnotationTimestamp)
  ) {
    return entry.latestAnnotationTimestamp;
  }

  // Priority 2: Use last annotation timestamp from array (last tool activity time)
  if (Array.isArray(entry.annotations) && entry.annotations.length > 0) {
    const annotation = entry.annotations[entry.annotations.length - 1];
    if (annotation && typeof annotation.timestamp === 'number') {
      return annotation.timestamp;
    }
  }

  // Priority 3: Use createdAt (stream creation time)
  if (typeof entry.createdAt === 'number' && Number.isFinite(entry.createdAt)) {
    return entry.createdAt;
  }

  // Priority 4: Use timestamp or updatedAt as fallback
  if (typeof entry.timestamp === 'number' && Number.isFinite(entry.timestamp)) {
    return entry.timestamp;
  }

  if (typeof entry.updatedAt === 'number' && Number.isFinite(entry.updatedAt)) {
    return entry.updatedAt;
  }

  // Final fallback: session start time (use 0 as placeholder - session start time not available here)
  return 0;
};

type StoredStreamLayoutState = {
  minimized?: string[];
  expanded?: string | null;
};

const TOOL_PREVIEW_BLACKLIST = new Set<string>([
  'p1_desktop_list_terminals',
  'p1_desktop',
  'p1_browser',
]);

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

const clamp = (value: number, min = 0, max = 1): number => Math.min(Math.max(value, min), max);

const toFiniteNumber = (value: unknown): number | null => {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === 'string') {
    const parsed = Number(value.trim());
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
};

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

const getLatestTerminalFrameEntry = (stream?: LiveStream | null): TerminalFrame | null => {
  if (!stream?.frames || stream.frames.length === 0) {
    return null;
  }
  for (let i = stream.frames.length - 1; i >= 0; i -= 1) {
    const frame = stream.frames[i];
    if (frame && frame.type === 'terminal') {
      return frame as TerminalFrame;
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

type AnnotationCoordinates = {
  x?: number;
  y?: number;
  windowCoordinates?: { x?: number; y?: number };
  windowBounds?: { x?: number; y?: number; width?: number; height?: number };
};

type BoundsWithSize = { x?: number; y?: number; width: number; height: number };

type BoundsLike =
  | {
      x?: number | null;
      y?: number | null;
      width?: number | null;
      height?: number | null;
    }
  | undefined
  | null;

const readBounds = (value: BoundsLike): BoundsWithSize | null => {
  if (!value || typeof value !== 'object') {
    return null;
  }
  const candidate = value as { x?: number; y?: number; width?: number; height?: number };
  const { x, y, width, height } = candidate;
  if (
    typeof width !== 'number' ||
    !Number.isFinite(width) ||
    width <= 0 ||
    typeof height !== 'number' ||
    !Number.isFinite(height) ||
    height <= 0
  ) {
    return null;
  }
  return { x, y, width, height };
};

const extractBoundsFromArgs = (args: Record<string, any>): BoundsWithSize | null => {
  const directBounds = readBounds(
    (args.windowBounds as BoundsLike) ??
      (args.window as BoundsLike) ??
      (args.bounds as BoundsLike) ??
      (args.captureBounds as BoundsLike)
  );
  if (directBounds) {
    return directBounds;
  }

  const widthCandidate =
    toFiniteNumber(args.windowWidth) ??
    toFiniteNumber(args.captureWidth) ??
    toFiniteNumber(args.viewportWidth);
  const heightCandidate =
    toFiniteNumber(args.windowHeight) ??
    toFiniteNumber(args.captureHeight) ??
    toFiniteNumber(args.viewportHeight);
  if (typeof widthCandidate === 'number' && typeof heightCandidate === 'number') {
    const xCandidate = toFiniteNumber(args.windowX) ?? toFiniteNumber(args.captureX);
    const yCandidate = toFiniteNumber(args.windowY) ?? toFiniteNumber(args.captureY);
    return {
      x: xCandidate ?? undefined,
      y: yCandidate ?? undefined,
      width: widthCandidate,
      height: heightCandidate,
    };
  }

  const viewportBounds = readBounds(args.pageOverview?.page?.viewport);
  if (viewportBounds) {
    return viewportBounds;
  }

  return null;
};

const computeOverlayFromCoordinates = (
  coords: AnnotationCoordinates,
  frame: VisualFrame
): { xPercent: number; yPercent: number } | null => {
  const baseWidth =
    coords.windowBounds?.width ??
    frame.viewportWidth ??
    frame.captureWidth ??
    frame.displayBounds?.width ??
    undefined;
  const baseHeight =
    coords.windowBounds?.height ??
    frame.viewportHeight ??
    frame.captureHeight ??
    frame.displayBounds?.height ??
    undefined;

  if (!baseWidth || !baseHeight) {
    return null;
  }

  const source = coords.windowCoordinates ?? coords;
  let adjustedX =
    typeof source.x === 'number' ? source.x : typeof coords.x === 'number' ? coords.x : undefined;
  let adjustedY =
    typeof source.y === 'number' ? source.y : typeof coords.y === 'number' ? coords.y : undefined;

  if (typeof adjustedX !== 'number' || typeof adjustedY !== 'number') {
    return null;
  }

  if (!coords.windowCoordinates && coords.windowBounds) {
    if (typeof coords.windowBounds.x === 'number') {
      adjustedX -= coords.windowBounds.x;
    }
    if (typeof coords.windowBounds.y === 'number') {
      adjustedY -= coords.windowBounds.y;
    }
  }

  return {
    xPercent: clamp(adjustedX / baseWidth),
    yPercent: clamp(adjustedY / baseHeight),
  };
};

const deriveOverlayFromAnnotations = (
  stream: LiveStream | null,
  frame: VisualFrame
): { xPercent: number; yPercent: number } | null => {
  if (!stream?.annotations || stream.annotations.length === 0) {
    return null;
  }
  for (let i = stream.annotations.length - 1; i >= 0; i--) {
    const annotation = stream.annotations[i] as ToolAnnotation | undefined;
    const coordinatesValue = (annotation as { coordinates?: AnnotationCoordinates } | undefined)
      ?.coordinates;
    if (!coordinatesValue || typeof coordinatesValue !== 'object') {
      continue;
    }
    const overlay = computeOverlayFromCoordinates(coordinatesValue, frame);
    if (overlay) {
      return overlay;
    }
  }
  return null;
};

const computeClickOverlay = (
  args: Record<string, any>,
  frame: VisualFrame
): { xPercent: number; yPercent: number } | null => {
  const argBounds = extractBoundsFromArgs(args);
  const baseWidth =
    argBounds?.width ??
    frame.viewportWidth ??
    frame.captureWidth ??
    frame.displayBounds?.width ??
    undefined;
  const baseHeight =
    argBounds?.height ??
    frame.viewportHeight ??
    frame.captureHeight ??
    frame.displayBounds?.height ??
    undefined;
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

  if (coordinateSystem === 'screen') {
    const screenBounds = argBounds ?? frame.displayBounds ?? null;
    if (screenBounds) {
      if (typeof screenBounds.x === 'number') {
        adjustedX -= screenBounds.x;
      }
      if (typeof screenBounds.y === 'number') {
        adjustedY -= screenBounds.y;
      }
    } else if (frame.displayBounds) {
      if (frame.displayBounds.x !== undefined) {
        adjustedX -= frame.displayBounds.x;
      }
      if (frame.displayBounds.y !== undefined) {
        adjustedY -= frame.displayBounds.y;
      }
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

  // Accept suggestions from finalize tool OR avatar speak action
  const isFinalize = normalizedId === FINALIZE_TOOL_ID;
  const isAvatarSpeak = normalizedId === 'p1_avatar' && (execution as any).args?.action === 'speak';

  if (!isFinalize && !isAvatarSpeak) {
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

/** Phoneme timing for lip sync */
interface TTSPhoneme {
  phoneme: string;
  start: number;
  end: number;
}

const extractSpeakAudioInfo = (
  value: unknown,
  visited: Set<unknown> = new Set()
): {
  audioPath: string;
  playedLocally: boolean;
  streamed?: boolean;
  phonemes?: TTSPhoneme[];
} | null => {
  if (!value) {
    return null;
  }

  if (Array.isArray(value)) {
    for (const entry of value) {
      const nested = extractSpeakAudioInfo(entry, visited);
      if (nested) {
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
  if (typeof record.audioPath === 'string') {
    // Extract phonemes if present (for phoneme-timed lip sync)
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
    if (!source) {
      continue;
    }
    const nested = extractSpeakAudioInfo(source, visited);
    if (nested) {
      return nested;
    }
  }

  return null;
};

const resolveSpeakAudioFromExecution = (
  execution: ToolExecutionRecord
): {
  audioPath: string;
  playedLocally: boolean;
  streamed?: boolean;
  phonemes?: TTSPhoneme[];
} | null => {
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
const FILLER_TRIGGER_DELAY_MS = 200;
const FILLER_COOLDOWN_MS = 4000;
const EARLY_ENDPOINT_DEBOUNCE_MS = 150;
const EARLY_ENDPOINT_MIN_CHARS = 3;
const EARLY_ENDPOINT_SHORT_WORDS = 1;
const EARLY_ENDPOINT_MAX_SHORT_CHARS = 12;
const normalizeSpokenText = (value: string): string =>
  value.toLowerCase().replace(/\s+/g, ' ').trim();

const shouldEndpointPartial = (value: string): boolean => {
  const trimmed = value.trim();
  if (trimmed.length < EARLY_ENDPOINT_MIN_CHARS) {
    return false;
  }
  if (/[.!?]\s*$/.test(trimmed)) {
    return true;
  }
  const words = trimmed.split(/\s+/).filter(Boolean);
  if (
    words.length <= EARLY_ENDPOINT_SHORT_WORDS &&
    trimmed.length <= EARLY_ENDPOINT_MAX_SHORT_CHARS
  ) {
    return true;
  }
  return false;
};

function buildTimelineItems(
  session: SessionConversation | null,
  hideToolEvents: boolean
): TextChatTimelineItem[] {
  if (!session) return [];

  const items: TextChatTimelineItem[] = [];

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
      session.sessionContext?.providerSettings?.chatProvider ?? 'unknown'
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

  // Helper to create synthetic assistant messages for tool display
  const createSyntheticMessage = (
    timestampMs: number,
    tools: ToolExecutionRecord[] = []
  ): TextChatTimelineItem => ({
    type: 'message',
    timestamp: new Date(timestampMs),
    data: {
      role: 'assistant',
      content: '',
      timestamp: new Date(timestampMs),
      messageType: 'thought',
      metadata: { syntheticThoughtFromToolReason: true },
      tools,
    } as any,
  });

  // If there are tool executions but no assistant messages, create synthetic messages
  const hasAssistantMessages = items.some(
    item => item.type === 'message' && item.data?.role === 'assistant'
  );
  const toolItems = items.filter(item => item.type === 'tool');

  if (!hasAssistantMessages && toolItems.length > 0) {
    // Group tools by 30-second windows
    const toolGroups: TextChatTimelineItem[][] = [];
    let currentGroup: TextChatTimelineItem[] = [];

    toolItems.forEach(toolItem => {
      if (currentGroup.length === 0) {
        currentGroup.push(toolItem);
      } else {
        const lastToolTime = currentGroup[currentGroup.length - 1].timestamp.getTime();
        const thisToolTime = toolItem.timestamp.getTime();
        if (thisToolTime - lastToolTime < 30000) {
          currentGroup.push(toolItem);
        } else {
          toolGroups.push(currentGroup);
          currentGroup = [toolItem];
        }
      }
    });
    if (currentGroup.length > 0) {
      toolGroups.push(currentGroup);
    }

    // Create synthetic message for each tool group
    toolGroups.forEach(group => {
      const tools = group.map(item => item.data as ToolExecutionRecord);
      items.push(createSyntheticMessage(group[0].timestamp.getTime() - 1, tools));
    });

    items.sort((a, b) => a.timestamp.getTime() - b.timestamp.getTime());
  }

  // Handle thought messages that were logged AFTER the finalize message due to provider buffering.
  // Some providers (like Gemini) buffer text and only persist it on process exit, which happens
  // after finalize_message writes its finalMessage. These thoughts logically belong BEFORE the
  // finalize message (they represent the reasoning that led to the tools being called).
  //
  // Strategy: Move any thought messages that come after the finalize message to appear right
  // after the last user message (where they logically belong as the start of reasoning).
  const finalizeMessageIndex = items.findIndex(
    item =>
      item.type === 'message' &&
      item.data?.role === 'assistant' &&
      (item.data as any)?.messageType === 'message'
  );

  let filteredItems = items;
  if (finalizeMessageIndex !== -1) {
    const finalizeTimestamp = items[finalizeMessageIndex].timestamp.getTime();

    // Find thoughts that come after finalize
    const thoughtsAfterFinalize: TextChatTimelineItem[] = [];
    const otherItems: TextChatTimelineItem[] = [];

    items.forEach(item => {
      const isThoughtAfterFinalize =
        item.type === 'message' &&
        item.data?.role === 'assistant' &&
        (item.data as any)?.messageType !== 'message' &&
        (item.timestamp?.getTime() ?? 0) > finalizeTimestamp;

      if (isThoughtAfterFinalize) {
        thoughtsAfterFinalize.push(item);
      } else {
        otherItems.push(item);
      }
    });

    // If there are thoughts after finalize, reorder them to appear after the last user message
    if (thoughtsAfterFinalize.length > 0) {
      // Find the last user message before finalize
      let lastUserIndex = -1;
      for (let i = 0; i < otherItems.length; i++) {
        if (
          otherItems[i].type === 'message' &&
          otherItems[i].data?.role === 'user' &&
          (otherItems[i].timestamp?.getTime() ?? 0) < finalizeTimestamp
        ) {
          lastUserIndex = i;
        }
      }

      if (lastUserIndex !== -1) {
        // Update timestamps of thoughts to be just after the user message
        const userTimestamp = otherItems[lastUserIndex].timestamp.getTime();
        thoughtsAfterFinalize.forEach((thought, idx) => {
          // Give each thought a timestamp just after user message (1ms apart to maintain order)
          const originalTimestampMs = thought.timestamp?.getTime?.();
          if (typeof originalTimestampMs === 'number' && Number.isFinite(originalTimestampMs)) {
            (thought as any).__originalTimestampMs = originalTimestampMs;
          }
          thought.timestamp = new Date(userTimestamp + 1 + idx);
        });

        // Insert thoughts right after the user message
        otherItems.splice(lastUserIndex + 1, 0, ...thoughtsAfterFinalize);
      }

      filteredItems = otherItems;
    }
  }

  // Associate tools with their preceding assistant message based on timestamp proximity
  const timeline: TextChatTimelineItem[] = [];
  const syntheticToolPlaceholders: TextChatTimelineItem[] = [];
  const addedToolKeys = new Set<string>(); // Track which tools have been added to prevent duplicates
  const pendingTools: Array<{
    key: string;
    execution: ToolExecutionRecord;
    timestamp: number;
  }> = [];

  const getChronologicalTimestamp = (item: TextChatTimelineItem): number => {
    const override = (item as any)?.__originalTimestampMs;
    if (typeof override === 'number' && Number.isFinite(override)) {
      return override;
    }
    const timestampMs = item.timestamp?.getTime?.();
    return typeof timestampMs === 'number' && Number.isFinite(timestampMs) ? timestampMs : 0;
  };

  const insertSyntheticAssistantMessage = (timestampMs: number): number => {
    const syntheticMessage = createSyntheticMessage(timestampMs);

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

  const transferSyntheticToolsToMessage = (messageItem: TextChatTimelineItem) => {
    if (syntheticToolPlaceholders.length === 0) {
      return;
    }

    // Don't transfer tools to the finalize message (messageType === 'message')
    // Those tools belong to the reasoning chain, not the final answer
    const isFinalizeMessage = (messageItem.data as any)?.messageType === 'message';
    if (isFinalizeMessage) {
      return;
    }

    const messageTimestamp = getChronologicalTimestamp(messageItem);

    // Find the most recent user message before this assistant message
    // Synthetic messages before that user message should NOT be transferred
    let userMessageCutoff = 0;
    for (let i = timeline.length - 1; i >= 0; i--) {
      const timelineItem = timeline[i];
      if (timelineItem.type === 'message' && timelineItem.data?.role === 'user') {
        const userTs = getChronologicalTimestamp(timelineItem);
        if (userTs < messageTimestamp) {
          userMessageCutoff = userTs;
          break;
        }
      }
    }

    for (let i = syntheticToolPlaceholders.length - 1; i >= 0; i -= 1) {
      const placeholder = syntheticToolPlaceholders[i];
      const placeholderTs = placeholder.timestamp.getTime();

      // Skip if synthetic is after the assistant message
      if (placeholderTs > messageTimestamp) {
        continue;
      }

      // Skip if synthetic is before the most recent user message
      // (it belongs to a previous turn, not this assistant message)
      if (placeholderTs < userMessageCutoff) {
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

  for (const item of filteredItems) {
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
      const messageEntry: TextChatTimelineItem = {
        ...item,
        data: {
          ...item.data,
          tools: existingTools,
        },
      };
      timeline.push(messageEntry);
      if (
        messageEntry.data.role === 'assistant' &&
        !(
          messageEntry.data?.metadata &&
          messageEntry.data.metadata.syntheticThoughtFromToolReason === true
        )
      ) {
        transferSyntheticToolsToMessage(messageEntry);
      }

      // Attach any pending tools waiting for the next assistant response
      if (messageEntry.data.role === 'assistant' && pendingTools.length > 0) {
        const messageTimestamp = getChronologicalTimestamp(messageEntry);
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
      let targetMessageTimestamp = Number.NEGATIVE_INFINITY;
      const toolTimestamp = item.timestamp.getTime();

      for (let i = timeline.length - 1; i >= 0; i--) {
        const timelineItem = timeline[i];
        if (timelineItem.type === 'message') {
          const messageTimestamp = getChronologicalTimestamp(timelineItem);

          // If we hit a user message that comes BEFORE the tool timestamp,
          // don't attach to any earlier assistant message - the tool belongs
          // to a new assistant turn that should come after this user message
          if (
            timelineItem.data.role === 'user' &&
            messageTimestamp <= toolTimestamp &&
            messageTimestamp > 0
          ) {
            // User message found between tool and any potential assistant target
            // This tool should start a new assistant turn, not attach to a previous one
            break;
          }

          // Found an assistant message that precedes this tool
          if (timelineItem.data.role === 'assistant' && messageTimestamp <= toolTimestamp) {
            if (messageTimestamp > targetMessageTimestamp) {
              targetMessageIndex = i;
              targetMessageTimestamp = messageTimestamp;
            }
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
        const diff = Math.abs(getChronologicalTimestamp(timelineItem) - pending.timestamp);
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

  // Sort tools within each message by timestamp (with millisecond precision)
  for (const item of timeline) {
    if (item.type === 'message' && Array.isArray(item.data.tools) && item.data.tools.length > 1) {
      item.data.tools.sort((a: ToolExecutionRecord, b: ToolExecutionRecord) => {
        const aTime =
          a.timestamp instanceof Date
            ? a.timestamp.getTime()
            : new Date(a.timestamp ?? 0).getTime();
        const bTime =
          b.timestamp instanceof Date
            ? b.timestamp.getTime()
            : new Date(b.timestamp ?? 0).getTime();
        return aTime - bTime;
      });
    }
  }

  return timeline;
}

const TOOL_REASON_KEYS_FOR_LATEST_MESSAGE = [
  'x_aglit_tool_reason',
  'toolReason',
  'description',
  'note',
] as const;

function extractReasonString(value: unknown): string | null {
  if (!value) {
    return null;
  }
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
  if (typeof value === 'object') {
    const text = (value as Record<string, unknown>).text;
    if (typeof text === 'string') {
      const trimmed = text.trim();
      return trimmed.length > 0 ? trimmed : null;
    }
  }
  return null;
}

function extractReasonFromSource(source: Record<string, unknown> | undefined): string | null {
  if (!source) {
    return null;
  }
  for (const key of TOOL_REASON_KEYS_FOR_LATEST_MESSAGE) {
    if (key in source) {
      const value = extractReasonString(source[key]);
      if (value) {
        return value;
      }
    }
  }
  return null;
}

function resolveToolReason(tools: ToolExecutionRecord[] | undefined): string | null {
  if (!Array.isArray(tools) || tools.length === 0) {
    return null;
  }

  for (let idx = tools.length - 1; idx >= 0; idx -= 1) {
    const execution = tools[idx];
    if (!execution || typeof execution !== 'object') {
      continue;
    }

    const sources: Array<Record<string, unknown> | undefined> = [];
    const args = execution.arguments;
    if (args && typeof args === 'object' && !Array.isArray(args)) {
      sources.push(args as Record<string, unknown>);
    }
    const metadata = execution.metadata;
    if (metadata && typeof metadata === 'object') {
      sources.push(metadata as Record<string, unknown>);
    }
    const resultMeta = (execution.result as any)?._meta;
    if (resultMeta && typeof resultMeta === 'object') {
      sources.push(resultMeta as Record<string, unknown>);
    }
    const fullToolData = (execution as any)?.fullToolData;
    if (fullToolData && typeof fullToolData === 'object') {
      if (fullToolData.metadata && typeof fullToolData.metadata === 'object') {
        sources.push(fullToolData.metadata as Record<string, unknown>);
      }
      const responseMeta = fullToolData.response?._meta;
      if (responseMeta && typeof responseMeta === 'object') {
        sources.push(responseMeta as Record<string, unknown>);
      }
    }

    for (const source of sources) {
      const reason = extractReasonFromSource(source);
      if (reason) {
        return reason;
      }
    }
  }

  return null;
}

function getLatestAssistantMessage(
  timeline: TextChatTimelineItem[]
): SessionConversation['messages'][number] | null {
  for (let index = timeline.length - 1; index >= 0; index -= 1) {
    const entry = timeline[index];
    if (entry.type !== 'message' || entry.data?.role !== 'assistant') {
      continue;
    }

    const isSyntheticThought = Boolean(
      (entry.data?.metadata as Record<string, unknown> | undefined)
        ?.syntheticThoughtFromToolReason === true
    );

    if (isSyntheticThought) {
      const reason = resolveToolReason(entry.data?.tools as ToolExecutionRecord[] | undefined);
      if (reason) {
        return entry.data;
      }
      continue;
    }

    return entry.data;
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
}: {
  agentId: string;
  agentName: string;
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
    sessionContext: {
      providerSettings: undefined,
    },
    pausedAction: null,
  };
}

export const ChatDialog = memo(function ChatDialog(props: ChatDialogProps) {
  // Debug re-renders
  useWhyDidYouUpdate('ChatDialog', props);

  const {
    allowSessionActions = true,
    messagePlaceholder,
    isOpen,
    agentId,
    mode = 'text',
    windowed = false,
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
    onChatDeleted,
    examplePhraseTagFilter = null,
    skipAutoOverlay = false,
    onModeChange,
    initialActiveStreamId = null,
  } = props;
  const isPublicLayout = layout === 'public';

  const setCurrentView = usePageStore(state => state.setCurrentView);
  const setToolPageToolId = usePageStore(state => state.setToolPageToolId);

  const {
    message,
    setMessage,
    loading,
    sessionId,
    agent,
    currentSession,
    examplePhrases,
    suggestedPhrases,
    streamingOutput,
    errorBanner,
    clearErrorBanner,
    pendingToolApproval,
    setPendingToolApproval,
    approvingToolId,
    rejectingToolId,
    liveStreams,
    canSend,
    handleApproveTool,
    handleRejectTool,
    handleSendMessage,
    sendVoiceMessage,
    handleExamplePhraseClick,
    resetAndClose,
    abortStreaming,
    isChatActive,
    hydratingSession,
    reconnectSession,
    handleQueueMessage,
    handleQueuePendingMessage,
    queuedMessages,
    queuedPendingCount,
    queueing,
    wasManuallyStoppedSession,
  } = useChatDialogController({ ...props, providerArgs });

  // Access the liveStreamStore for expanded stream lookup
  const getStreamFromStore = useLiveStreamStore(state => state.getStream);

  const [publishDialogOpen, setPublishDialogOpen] = useState(false);
  const [publishApiAgent, setPublishApiAgent] = useState<ApiAgent | null>(null);
  const [publishLoading, setPublishLoading] = useState(false);
  const [settingsDialogOpen, setSettingsDialogOpen] = useState(false);
  const [settingsDialogTab, setSettingsDialogTab] = useState<ChatSessionSettingsTab>('details');
  const [configSection, setConfigSection] = useState<ChatConfigSection>('session');
  const [docsDialogOpen, setDocsDialogOpen] = useState(false);
  const [docsTab, setDocsTab] = useState<'overview' | 'api'>('overview');
  const [closeResourcesLoading, setCloseResourcesLoading] = useState(false);
  const [renameDialogOpen, setRenameDialogOpen] = useState(false);
  const [renameValue, setRenameValue] = useState('');
  const [renameSubmitting, setRenameSubmitting] = useState(false);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [deleteSubmitting, setDeleteSubmitting] = useState(false);
  // Only enable voice mode when explicitly opened in voice mode
  // Don't auto-enable based on session's stored voiceMode - that's just for persistence
  const [isVoiceMode, setIsVoiceMode] = useState(() => mode === 'voice');
  // Track mic mute state - when muted, stays in avatar mode but doesn't send audio
  const [isMicMuted, setIsMicMuted] = useState(false);
  const [autoApproveTools, setAutoApproveTools] = useState(false);
  const autoApproveOverrideRef = useRef<{ value: boolean; timestamp: number } | null>(null);
  // Track voice mode override to avoid UI flicker when toggling
  const voiceModeOverrideRef = useRef<{ value: boolean; timestamp: number } | null>(null);
  const [shareUserActionsWithAgent, setShareUserActionsWithAgent] = useState(true);
  const [showHiddenMessages, setShowHiddenMessages] = useState(false);
  const [showRejectReasonDialog, setShowRejectReasonDialog] = useState(false);
  const [rejectReason, setRejectReason] = useState('');
  const { t, i18n } = useTypedTranslation();
  // System provider settings from SSOT store
  const systemChatProvider = useProviderSettingsStore(state => state.chatProvider);
  const systemVisionProvider = useProviderSettingsStore(state => state.visionProvider);
  // Use agent-specific TTS voice (SSOT) with fallback to default
  const ttsVoice = agent?.providerSettings?.ttsVoice ?? DEFAULT_NEW_AGENT_VOICE_ID;
  const avatarModel = useProviderSettingsStore(state => state.avatarModel);
  const setPreferredUIMode = useProviderSettingsStore(state => state.setPreferredUIMode);
  const [stickyPendingApproval, setStickyPendingApproval] = useState<SessionPausedAction | null>(
    null
  );
  const [dismissedApprovalId, setDismissedApprovalId] = useState<string | null>(null);
  const [userMessageSentCounter, setUserMessageSentCounter] = useState(0);
  const [waveSignal, setWaveSignal] = useState(0);
  const [isWaveActive, setIsWaveActive] = useState(false);
  // State for fetched full profile security data
  const [fetchedProfiles, setFetchedProfiles] = useState<{
    browserProfile?: ProfileSecurityData;
    terminalProfile?: ProfileSecurityData;
    desktopAppProfile?: ProfileSecurityData;
  }>({});
  const { tools: allTools, getAllTools } = useAllTools();
  const { error: showError } = useToast();
  const refreshSessionHistory = useSessionHistoryStore(state => state.loadRecentConversations);
  const sessionTitle = useMemo(
    () => currentSession?.title ?? initialSession?.title ?? 'Session',
    [currentSession?.title, initialSession?.title]
  );

  useEffect(() => {
    if (waveSignal === 0) {
      return;
    }
    setIsWaveActive(true);
    const timeoutId = window.setTimeout(() => setIsWaveActive(false), 3800);
    return () => window.clearTimeout(timeoutId);
  }, [waveSignal]);

  useEffect(() => {
    void getAllTools();
  }, [getAllTools]);

  // Preload VRM model in background so avatar mode is instant
  useEffect(() => {
    if (!avatarModel) return;
    const modelInfo = getAvatarModel(avatarModel);
    const rawPath = modelInfo?.path ?? AVATAR_MODELS[0].path;
    const modelPath = getAssetPath(rawPath.startsWith('/') ? rawPath.slice(1) : rawPath);
    // Fire and forget - preload in background
    void preloadVRM(modelPath);
  }, [avatarModel]);

  // Check if we're in Electron with overlay support - hide dialog immediately if so
  const hasElectronOverlay = useMemo(() => {
    const electronAPI = (
      window as unknown as {
        electronAPI?: {
          avatarMode?: {
            enable: (agentId: string, sessionId: string) => Promise<{ success: boolean }>;
          };
        };
      }
    ).electronAPI;
    return Boolean(electronAPI?.avatarMode?.enable);
  }, []);

  // Auto-enable avatar overlay mode when chat dialog opens
  const avatarOverlayEnabledRef = useRef(false);
  // Start as true if we have Electron overlay - hide dialog immediately
  // But not when skipAutoOverlay is true (e.g., expand from overlay to main app)
  const [avatarOverlayActive, setAvatarOverlayActive] = useState(
    hasElectronOverlay && !skipAutoOverlay
  );

  // Enable overlay immediately when dialog opens - no sessionId required
  // Session will be created lazily when first message is sent
  // Skip when windowed=true (we're already in windowed mode)
  useEffect(() => {
    // Skip if windowed mode (we're already in the overlay), not open, already enabled, or explicitly skipped
    if (windowed || !isOpen || avatarOverlayEnabledRef.current || skipAutoOverlay) {
      return;
    }

    // Check if running in Electron with avatar overlay support
    const electronAPI = (
      window as unknown as {
        electronAPI?: {
          avatarMode?: {
            enable: (
              agentId: string,
              sessionId?: string | null,
              mode?: 'text' | 'voice',
              initialData?: {
                agentName?: string;
                introductionPhrases?: string[];
                examplePhrases?: string[];
                examplePhraseTagFilter?: string | string[];
                skipMinimize?: boolean;
              }
            ) => Promise<{ success: boolean; windowKey?: string }>;
            disable: () => Promise<{ success: boolean }>;
          };
        };
      }
    ).electronAPI;

    const avatarMode = electronAPI?.avatarMode;
    if (avatarMode?.enable) {
      avatarOverlayEnabledRef.current = true;
      console.log(
        '[ChatDialog] Enabling avatar overlay for agent:',
        agentId,
        'mode:',
        mode,
        'sessionId:',
        sessionId ?? 'pending',
        'skipMinimize:',
        !!initialSession
      );
      avatarMode
        .enable(agentId, sessionId ?? null, mode, {
          agentName: agent?.name,
          introductionPhrases: suggestedPhrases?.introductionPhrase
            ? [suggestedPhrases.introductionPhrase, ...(agent?.introductionPhrases ?? [])]
            : agent?.introductionPhrases,
          examplePhrases: examplePhrases,
          examplePhraseTagFilter: examplePhraseTagFilter ?? undefined,
          // Skip minimize when opening existing sessions (has messages)
          skipMinimize: initialSession?.messages && initialSession.messages.length > 0,
        })
        .then(result => {
          if (result.success) {
            console.log('[ChatDialog] Avatar overlay enabled, windowKey:', result.windowKey);
            setAvatarOverlayActive(true);
          } else {
            // Overlay failed, show the dialog
            console.warn('[ChatDialog] Avatar overlay failed, showing dialog');
            setAvatarOverlayActive(false);
          }
        })
        .catch(err => {
          console.warn('[ChatDialog] Failed to enable avatar overlay:', err);
          // Overlay failed, show the dialog
          setAvatarOverlayActive(false);
        });
    } else {
      // No Electron overlay support, show the dialog
      setAvatarOverlayActive(false);
    }
  }, [windowed, isOpen, agentId, sessionId, initialSession, examplePhraseTagFilter]);

  // When sessionId becomes available, update the overlay window
  useEffect(() => {
    if (!sessionId || !avatarOverlayActive) return;

    const electronAPI = (
      window as unknown as {
        electronAPI?: {
          avatarMode?: {
            updateSession?: (agentId: string, sessionId: string) => Promise<{ success: boolean }>;
          };
        };
      }
    ).electronAPI;

    if (electronAPI?.avatarMode?.updateSession) {
      console.log('[ChatDialog] Updating overlay session:', { agentId, sessionId });
      electronAPI.avatarMode.updateSession(agentId, sessionId).catch(err => {
        console.warn('[ChatDialog] Failed to update overlay session:', err);
      });
    }
  }, [sessionId, agentId, avatarOverlayActive]);

  // Reset avatar overlay state when dialog closes/opens
  useEffect(() => {
    if (!isOpen) {
      // Dialog is closing - disable the overlay window too
      avatarOverlayEnabledRef.current = false;
      setAvatarOverlayActive(false);

      // Actually close the overlay window to prevent duplicates when reopening
      const electronAPI = (
        window as unknown as {
          electronAPI?: {
            avatarMode?: {
              disable: (sessionIdOrKey?: string) => Promise<{ success: boolean }>;
            };
          };
        }
      ).electronAPI;
      if (electronAPI?.avatarMode?.disable && sessionId) {
        console.log('[ChatDialog] Dialog closing, disabling overlay for session:', sessionId);
        electronAPI.avatarMode.disable(sessionId).catch(err => {
          console.warn('[ChatDialog] Failed to disable overlay on close:', err);
        });
      }
    } else if (hasElectronOverlay && !skipAutoOverlay) {
      // When reopening in Electron, hide dialog immediately again
      // But not when skipAutoOverlay is true (e.g., expand from overlay)
      setAvatarOverlayActive(true);
    }
  }, [isOpen, hasElectronOverlay, skipAutoOverlay, sessionId]);

  // Listen for overlay closed events to restore dialog
  useEffect(() => {
    const electronAPI = (
      window as unknown as {
        electronAPI?: {
          avatarMode?: {
            onOverlayClosed?: (
              callback: (data: { sessionId: string | null; agentId: string }) => void
            ) => () => void;
          };
        };
      }
    ).electronAPI;

    if (!electronAPI?.avatarMode?.onOverlayClosed) return;

    const unsubscribe = electronAPI.avatarMode.onOverlayClosed(data => {
      // Match by sessionId if available, otherwise by agentId
      const isOurOverlay =
        (data.sessionId && data.sessionId === sessionId) ||
        (!data.sessionId && data.agentId === agentId);

      if (isOurOverlay) {
        console.log('[ChatDialog] Avatar overlay closed, restoring dialog');
        setAvatarOverlayActive(false);
        avatarOverlayEnabledRef.current = false;
      }
    });

    return unsubscribe;
  }, [sessionId, agentId]);

  // Listen for open-stream events from overlay (clicking stream in dock opens it in main app)
  useEffect(() => {
    const electronAPI = (
      window as unknown as {
        electronAPI?: {
          avatarMode?: {
            onOpenStream?: (
              callback: (data: {
                sessionId: string | null;
                agentId: string;
                streamId: string;
              }) => void
            ) => () => void;
          };
        };
      }
    ).electronAPI;

    if (!electronAPI?.avatarMode?.onOpenStream) return;

    const unsubscribe = electronAPI.avatarMode.onOpenStream(data => {
      // Match by sessionId if available, otherwise by agentId
      const isOurs =
        (data.sessionId && data.sessionId === sessionId) ||
        (!data.sessionId && data.agentId === agentId);

      if (isOurs && data.streamId) {
        console.log('[ChatDialog] Opening stream from overlay:', data.streamId);
        // Restore dialog first (overlay is closing)
        setAvatarOverlayActive(false);
        avatarOverlayEnabledRef.current = false;
        // Then expand the stream
        setActiveStreamId(data.streamId);
      }
    });

    return unsubscribe;
  }, [sessionId, agentId]);

  // Listen for tool actions from overlay (approve/reject)
  useEffect(() => {
    const electronAPI = (
      window as unknown as {
        electronAPI?: {
          avatarMode?: {
            onToolAction?: (
              callback: (data: {
                sessionId: string | null;
                agentId: string;
                action: 'approve' | 'reject';
                toolExecutionId: string;
                tool?: unknown;
                reason?: string;
                targetSessionId: string;
              }) => void
            ) => () => void;
          };
        };
      }
    ).electronAPI;

    if (!electronAPI?.avatarMode?.onToolAction) return;

    const unsubscribe = electronAPI.avatarMode.onToolAction(data => {
      // Match by sessionId if available, otherwise by agentId
      const isOurs =
        (data.sessionId && data.sessionId === sessionId) ||
        (!data.sessionId && data.agentId === agentId);

      if (!isOurs) return;

      if (data.action === 'approve') {
        console.log('[ChatDialog] Tool approval from overlay:', data.toolExecutionId);
        handleApproveTool(data.toolExecutionId, { silent: true });
      } else if (data.action === 'reject') {
        console.log('[ChatDialog] Tool rejection from overlay:', data.toolExecutionId);
        handleRejectTool(data.toolExecutionId, data.reason);
      }
    });

    return unsubscribe;
  }, [sessionId, agentId, handleApproveTool, handleRejectTool]);

  const availableToolsById = useMemo(() => {
    const map = new Map<string, MCPTool>();
    allTools.forEach(tool => {
      const id = typeof tool.id === 'string' && tool.id ? tool.id : tool.name;
      if (typeof id === 'string' && id.trim().length > 0) {
        map.set(id, tool);
        // Add legacy alias for list_tools → list_tool_names
        if (id === 'p1_system_list_tools') {
          map.set('p1_system_list_tool_names', tool);
        }
      }
    });
    return map;
  }, [allTools]);

  const sessionSecuritySnapshot = currentSession?.sessionContext?.securitySnapshot;
  const sessionProfileIds = useMemo(() => {
    const profiles = currentSession?.sessionContext?.profiles;
    const agentSecurity = agent?.securityConfig as AgentSecurityConfig | undefined;
    const browserProfileId =
      profiles?.browserProfileId ??
      sessionSecuritySnapshot?.browserProfile?.id ??
      (currentSession as any)?.profiles?.browserProfileId ??
      agentSecurity?.browserProfileId ??
      undefined;
    const terminalProfileId =
      profiles?.terminalProfileId ??
      sessionSecuritySnapshot?.terminalProfile?.id ??
      (currentSession as any)?.profiles?.terminalProfileId ??
      agentSecurity?.terminalProfileId ??
      undefined;
    const desktopAppProfileId =
      profiles?.desktopAppProfileId ??
      sessionSecuritySnapshot?.desktopAppProfile?.id ??
      (currentSession as any)?.profiles?.desktopAppProfileId ??
      agentSecurity?.desktopAppProfileId ??
      undefined;
    return {
      browserProfileId,
      terminalProfileId,
      desktopAppProfileId,
    };
  }, [currentSession, agent?.securityConfig, sessionSecuritySnapshot]);

  // Fetch full profile data when profile IDs change
  useEffect(() => {
    if (isPublicLayout) {
      // Remote/public chat does not expose desktop/terminal profiles; skip optional fetches.
      setFetchedProfiles({});
      return;
    }

    if (sessionSecuritySnapshot) {
      setFetchedProfiles({
        browserProfile: sessionSecuritySnapshot.browserProfile,
        terminalProfile: sessionSecuritySnapshot.terminalProfile,
        desktopAppProfile: sessionSecuritySnapshot.desktopAppProfile,
      });
      return;
    }

    const canFetchBrowserProfile = availableToolsById.has('p1_browser_profile');
    const canFetchTerminalProfile = availableToolsById.has('p1_terminal_profile');
    const canFetchDesktopProfile = availableToolsById.has('p1_desktop_profile');

    if (!canFetchBrowserProfile && !canFetchTerminalProfile && !canFetchDesktopProfile) {
      return;
    }

    const fetchProfiles = async () => {
      const newProfiles: typeof fetchedProfiles = {};

      // Fetch browser profile
      if (canFetchBrowserProfile && sessionProfileIds.browserProfileId) {
        try {
          const result = await systemTools.browserProfile(
            { action: 'get' as const, profileId: sessionProfileIds.browserProfileId },
            'Fetching browser profile for session'
          );
          const profile = (result.data as { profile?: unknown } | undefined)?.profile as any;
          if (result.success && profile) {
            newProfiles.browserProfile = {
              id: profile.id,
              name: profile.name,
              description: profile.description,
              allowedOrigins: profile.settings?.securitySettings?.allowedOrigins,
            };
          }
        } catch {
          // Ignore fetch errors - will fall back to managed profile lookup
        }
      }

      // Fetch terminal profile
      if (canFetchTerminalProfile && sessionProfileIds.terminalProfileId) {
        try {
          const result = await systemTools.terminalProfile(
            { action: 'get' as const, profileId: sessionProfileIds.terminalProfileId },
            'Fetching terminal profile for session'
          );
          const profile = (result.data as { profile?: unknown } | undefined)?.profile as any;
          if (result.success && profile) {
            newProfiles.terminalProfile = {
              id: profile.id,
              name: profile.name,
              description: profile.description,
              allowedCommands: profile.settings?.securitySettings?.allowedCommands,
              allowedReadDirectories: profile.settings?.securitySettings?.allowedReadDirectories,
              allowedWriteDirectories: profile.settings?.securitySettings?.allowedWriteDirectories,
            };
          }
        } catch {
          // Ignore fetch errors - will fall back to managed profile lookup
        }
      }

      // Fetch desktop app profile
      if (canFetchDesktopProfile && sessionProfileIds.desktopAppProfileId) {
        try {
          const result = await systemTools.desktopProfile(
            { action: 'get' as const, profileId: sessionProfileIds.desktopAppProfileId },
            'Fetching desktop app profile for session'
          );
          const profile = (result.data as { profile?: unknown } | undefined)?.profile as any;
          if (result.success && profile) {
            newProfiles.desktopAppProfile = {
              id: profile.id,
              name: profile.name,
              description: profile.description,
              allowedAppIds: profile.settings?.securitySettings?.allowedAppIds,
            };
          }
        } catch {
          // Ignore fetch errors - will fall back to managed profile lookup
        }
      }

      setFetchedProfiles(newProfiles);
    };

    fetchProfiles();
  }, [
    availableToolsById,
    isPublicLayout,
    sessionSecuritySnapshot,
    sessionProfileIds.browserProfileId,
    sessionProfileIds.terminalProfileId,
    sessionProfileIds.desktopAppProfileId,
  ]);

  // Combine profile IDs with fetched profile data
  const sessionProfiles = useMemo(
    () => ({
      ...sessionProfileIds,
      browserProfile: fetchedProfiles.browserProfile,
      terminalProfile: fetchedProfiles.terminalProfile,
      desktopAppProfile: fetchedProfiles.desktopAppProfile,
    }),
    [sessionProfileIds, fetchedProfiles]
  );
  const [showAvatarApprovalDialog, setShowAvatarApprovalDialog] = useState(false);

  const sessionIdForStreams = useMemo(
    () => currentSession?.id ?? sessionId ?? initialSession?.id ?? null,
    [currentSession?.id, initialSession?.id, sessionId]
  );

  // Keep the latest pending approval sticky so the dialog doesn't disappear if the backend clears it early
  // But clear it when the approval status changes to approved/rejected
  useEffect(() => {
    if (pendingToolApproval) {
      setStickyPendingApproval(pendingToolApproval);
      // If approval has been resolved (approved/rejected), clear sticky after a short delay
      // This allows the UI to show the approved/rejected state briefly
      if (pendingToolApproval.status !== 'pending') {
        const timeout = setTimeout(() => setStickyPendingApproval(null), 100);
        return () => clearTimeout(timeout);
      }
      return;
    }
    // When pendingToolApproval becomes null:
    // - If sticky is still 'pending', keep it (backend cleared early)
    // - If sticky was already resolved (approved/rejected), clear it
    setStickyPendingApproval((prev: SessionPausedAction | null) =>
      prev && prev.status === 'pending' ? prev : null
    );
  }, [pendingToolApproval]);

  const effectivePendingApproval = pendingToolApproval ?? stickyPendingApproval;
  const effectivePendingApprovalId = effectivePendingApproval?.id ?? null;

  useEffect(() => {
    if (!effectivePendingApprovalId) {
      if (dismissedApprovalId !== null) {
        setDismissedApprovalId(null);
      }
      if (showAvatarApprovalDialog) {
        setShowAvatarApprovalDialog(false);
      }
      return;
    }
    if (dismissedApprovalId && dismissedApprovalId !== effectivePendingApprovalId) {
      setDismissedApprovalId(null);
    }
  }, [dismissedApprovalId, effectivePendingApprovalId, showAvatarApprovalDialog]);

  const timelineStreamResolver = useMemo(() => {
    if (!sessionIdForStreams) {
      return null;
    }
    return (streamId: string) => getStreamFromStore(sessionIdForStreams, streamId);
  }, [getStreamFromStore, sessionIdForStreams]);

  const toolSummary = useMemo(() => {
    const executions = currentSession?.toolExecutions ?? [];

    // Helper to get operation label from result's operation field
    const getOperationLabel = (
      result: Record<string, unknown> | undefined
    ): { operation: string | null; operationLabel: string | null } => {
      if (!result) return { operation: null, operationLabel: null };

      // Check for operation field in result (standardized field for CRUD operations)
      const operation = result.operation as string | undefined;
      if (typeof operation === 'string' && operation.trim().length > 0) {
        const operationLabels: Record<string, string> = {
          // CRUD operations
          created: 'Create',
          updated: 'Update',
          deleted: 'Delete',
          cloned: 'Clone',
          // Action-based operations
          list: 'List',
          create: 'Create',
          read: 'Read',
          update: 'Update',
          delete: 'Delete',
          search: 'Search',
          complete: 'Complete',
          send: 'Send',
          open: 'Open',
          close: 'Close',
          switch: 'Switch',
          get_directions: 'Get Directions',
          search_location: 'Search Location',
          open_location: 'Open Location',
          search_nearby: 'Search Nearby',
          list_lists: 'List Lists',
          list_folders: 'List Folders',
          create_list: 'Create List',
          list_albums: 'List Albums',
          list_photos: 'List Photos',
          export: 'Export',
          read_inbox: 'Read Inbox',
          read_message: 'Read Message',
          list_mailboxes: 'List Mailboxes',
        };
        const label = operationLabels[operation] || operation;
        return { operation, operationLabel: label };
      }

      return { operation: null, operationLabel: null };
    };

    const executionStats = new Map<
      string,
      {
        name: string;
        displayName: string;
        icon: string | null;
        count: number;
        operations: Map<string, { label: string; count: number }>;
      }
    >();

    executions.forEach(exec => {
      const name = exec?.toolName ?? 'Unknown Tool';
      const result = exec?.result as Record<string, unknown> | undefined;
      const { operation, operationLabel } = getOperationLabel(result);

      const metadata = exec?.metadata as Record<string, unknown> | undefined;
      const metadataDisplayName =
        typeof metadata?.displayName === 'string' && metadata.displayName.trim().length > 0
          ? metadata.displayName.trim()
          : null;
      const execDisplayName =
        typeof exec?.displayName === 'string' && exec.displayName.trim().length > 0
          ? exec.displayName.trim()
          : null;
      let displayName = metadataDisplayName ?? execDisplayName ?? name;

      // If we have an operation label, prefix the display name with it
      if (operationLabel) {
        displayName = `${operationLabel} ${displayName}`;
      }

      const icon = resolveToolIcon(name, metadata, exec?.result);

      const existing = executionStats.get(name);
      if (existing) {
        existing.count += 1;
        if (!existing.icon && icon) existing.icon = icon;
        if (existing.displayName === name && displayName !== name) {
          existing.displayName = displayName;
        }
        if (operation) {
          const existingOperation = existing.operations.get(operation);
          if (existingOperation) {
            existingOperation.count += 1;
          } else {
            existing.operations.set(operation, {
              label: operationLabel ?? operation,
              count: 1,
            });
          }
        }
      } else {
        const operations = new Map<string, { label: string; count: number }>();
        if (operation) {
          operations.set(operation, { label: operationLabel ?? operation, count: 1 });
        }
        executionStats.set(name, { name, displayName, icon, count: 1, operations });
      }
    });

    const sessionToolIds = currentSession?.sessionContext?.toolIds;
    const toolIdSource =
      Array.isArray(sessionToolIds) && sessionToolIds.length > 0
        ? sessionToolIds
        : Array.isArray(agent?.toolIds) && agent.toolIds.length > 0
          ? (agent.toolIds as string[])
          : [];
    const agentToolIds = new Set<string>(toolIdSource);
    if (!Array.isArray(sessionToolIds) || sessionToolIds.length === 0) {
      ALWAYS_ENABLED_TOOL_IDS.forEach(id => agentToolIds.add(id));
    }

    const isRemoteMcpChannel =
      currentSession?.sessionContext?.channel === 'remote-mcp' || isPublicLayout;
    if (!isRemoteMcpChannel) {
      agentToolIds.delete('p1_system_copy_user_message');
      agentToolIds.delete('p1_system_copy_assistant_response');
      agentToolIds.delete('p1_system_start_session');
      agentToolIds.delete('p1_system_stop_session');
    }

    const toolList =
      agentToolIds.size > 0 ? Array.from(agentToolIds) : Array.from(executionStats.keys());

    const normalizeSchema = (
      schema: ExtendedJSONSchema | null | undefined
    ): ExtendedJSONSchema | undefined => {
      return schema ?? undefined;
    };

    const extractOperationMeta = (
      schema: ExtendedJSONSchema | undefined
    ): Array<{ name: string; label: string; description?: string }> => {
      const properties = (schema?.properties as Record<string, any> | undefined) ?? {};
      const candidate = properties.action ?? properties.operation;
      const enumValues = candidate?.enum;
      if (!Array.isArray(enumValues)) {
        return [];
      }
      const presentation = candidate?.x_enum_presentation as Record<string, unknown> | undefined;
      return enumValues
        .filter((value): value is string => typeof value === 'string')
        .map(value => ({
          name: value,
          label: value.replace(/_/g, ' '),
          description:
            typeof presentation?.[value] === 'string'
              ? String(presentation[value]).trim()
              : undefined,
        }));
    };

    const buildOperationSummaries = (
      operations: Array<{ name: string; label: string; description?: string }>,
      autoExecuteSetting: boolean | string[] | undefined
    ) =>
      operations.map(operation => ({
        ...operation,
        autoExecute:
          autoExecuteSetting === true ||
          (Array.isArray(autoExecuteSetting) && autoExecuteSetting.includes(operation.name)),
      }));

    return toolList.map(id => {
      const toolId = id.split('::')[0];
      const executionMeta = executionStats.get(id);
      const availableMeta = availableToolsById.get(toolId);
      const schema = getToolSchema(toolId);
      const schemaDisplayName = schema?.displayName;
      const displayName =
        (availableMeta?.displayName as string | undefined)?.trim() ||
        executionMeta?.displayName ||
        schemaDisplayName ||
        toolId;
      const icon =
        (availableMeta?.appIcon as string | undefined) ||
        (availableMeta?.icon as string | undefined) ||
        resolveToolIcon(toolId, availableMeta as any);
      const count = executionMeta?.count ?? 0;

      const autoExecuteSetting = availableMeta?.autoExecute;
      const autoExecute =
        autoExecuteSetting === true ||
        (Array.isArray(autoExecuteSetting) && autoExecuteSetting.length > 0);
      const operations = extractOperationMeta(
        normalizeSchema(availableMeta?.inputSchema) ?? normalizeSchema(schema?.inputSchema)
      );
      const observedOperations = executionMeta?.operations ?? new Map();
      const operationSummaries = buildOperationSummaries(
        operations.length > 0
          ? operations
          : Array.from(observedOperations.keys()).map(name => ({
              name,
              label: observedOperations.get(name)?.label ?? name.replace(/_/g, ' '),
            })),
        autoExecuteSetting
      ).map(operation => ({
        ...operation,
        count: observedOperations.get(operation.name)?.count ?? 0,
      }));
      return {
        name: toolId,
        displayName,
        icon: icon ?? null,
        count,
        autoExecute,
        operations: operationSummaries,
      };
    });
  }, [
    agent?.toolIds,
    availableToolsById,
    currentSession?.toolExecutions,
    currentSession?.sessionContext?.channel,
    currentSession?.sessionContext?.toolIds,
    isPublicLayout,
  ]);

  useEffect(() => {
    if (renameDialogOpen) {
      setRenameValue(stripPastedTags(sessionTitle));
    }
  }, [renameDialogOpen, sessionTitle]);

  useEffect(() => {
    if (!settingsDialogOpen) {
      return;
    }
    void reconnectSession();
  }, [reconnectSession, settingsDialogOpen]);

  useEffect(() => {
    const activeSessionId = currentSession?.id ?? null;
    const previousSessionId = prevSessionIdRef.current;
    const savedAutoApprove = currentSession?.sessionContext?.autoApproveTools;
    const override = autoApproveOverrideRef.current;

    // Prefer recent override (e.g., just toggled) to avoid UI flicker
    if (override && Date.now() - override.timestamp < 10_000) {
      if (autoApproveTools !== override.value) {
        setAutoApproveTools(override.value);
      }
    } else {
      autoApproveOverrideRef.current = null;
      if (typeof savedAutoApprove === 'boolean' && savedAutoApprove !== autoApproveTools) {
        setAutoApproveTools(savedAutoApprove);
      } else if (
        previousSessionId &&
        previousSessionId !== activeSessionId &&
        typeof savedAutoApprove !== 'boolean'
      ) {
        // Default to false when switching sessions without an explicit value
        setAutoApproveTools(false);
      }
    }

    setShareUserActionsWithAgent(true);
    prevSessionIdRef.current = activeSessionId;
  }, [autoApproveTools, currentSession?.id, currentSession?.sessionContext?.autoApproveTools]);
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

  // NOTE: Auto-approval of tools is now handled entirely by the backend.
  // The backend reads autoApproveTools from session-config.json and automatically
  // approves tools when that setting is true. We no longer auto-approve from the
  // frontend because:
  // 1. The PATCH to toggle agent mode can fail (CORS, network, etc.)
  // 2. Optimistic updates caused tools to be approved even when backend didn't persist the setting
  // 3. This led to confusing behavior where UI showed agent mode ON but notifications still fired
  // See: agent-management-service.ts handleToolExecute() for backend auto-approve logic

  const sessionDocsApiBaseUrl = useMemo(
    () => `http://localhost:${docsServerPort}`,
    [docsServerPort]
  );
  const chatDocOperationIds = useMemo(() => ['executeTool'], []);

  // Voice transcription state for displaying what user says
  const [voiceTranscription, setVoiceTranscription] = useState<string | null>(null);
  // Voice LLM response for displaying assistant responses
  const [voiceAssistantResponse, setVoiceAssistantResponse] = useState<string | null>(null);
  // Last user message sent via chat (shown briefly in avatar mode like transcription)
  const [lastUserMessage, setLastUserMessage] = useState<string | null>(null);
  // Wake word listening state - avatar shows "looking around" animation when waiting for wake word
  const [isWakeWordListening, setIsWakeWordListening] = useState(false);
  // Counter to trigger greeting animation on focus (incremented on focus gain)
  const [greetingTrigger, setGreetingTrigger] = useState(0);
  const lastUserMessageTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Timer to auto-clear voice transcription (fade away user message after display)
  const voiceTranscriptionTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Track window focus to disable TTS in background windows (only frontmost plays audio)
  const [windowFocused, setWindowFocused] = useState(() =>
    typeof document !== 'undefined' ? document.hasFocus() : true
  );

  useEffect(() => {
    const handleFocus = () => setWindowFocused(true);
    const handleBlur = () => setWindowFocused(false);
    const handleVisibilityChange = () => {
      setWindowFocused(document.visibilityState === 'visible' && document.hasFocus());
    };

    window.addEventListener('focus', handleFocus);
    window.addEventListener('blur', handleBlur);
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      window.removeEventListener('focus', handleFocus);
      window.removeEventListener('blur', handleBlur);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, []);

  // TTS audio playback for voice responses
  const {
    queueAudio: queueTTSAudio,
    stopPlayback: stopTTSPlayback,
    isPlaying: isTTSPlaying,
    audioLevel: ttsAudioLevel,
    audioStartTime: ttsAudioStartTime,
  } = useVoicePlayback({
    debug: true,
    // In overlay window (windowed=true): always play audio
    // In main window: disable when not focused to prevent duplicate audio
    disabled: !windowed && !windowFocused,
  });
  // Track current phoneme schedule for lip sync (from TTS responses)
  const [currentPhonemeSchedule, setCurrentPhonemeSchedule] = useState<
    Array<{ phoneme: string; start: number; end: number }>
  >([]);

  const playedSpeakAudioRef = useRef<Set<string>>(new Set());
  const fillerTimerRef = useRef<number | null>(null);
  const fillerCooldownRef = useRef<number>(0);
  const fillerActiveRef = useRef<boolean>(false);
  const lastFillerIndexRef = useRef<number>(-1);
  // Legacy auto-speak refs - still used for cleanup during interrupts
  // The actual auto-speak processing is now handled by VoiceChatContainer's sentence-chunking
  const autoSpeakQueueRef = useRef<string[]>([]);
  const autoSpeakBufferRef = useRef<string>('');
  const autoSpeakDisabledRef = useRef<boolean>(false);
  const lastStreamingOutputRef = useRef<string>('');
  const bargeInUntilRef = useRef<number>(0);
  const partialCommitTimerRef = useRef<number | null>(null);
  const lastPartialRef = useRef<string>('');
  const earlyCommitRef = useRef<{ text: string; timestamp: number } | null>(null);

  const playTTSAudioFromUrl = useCallback(
    async (audioPath: string) => {
      if (Date.now() < bargeInUntilRef.current) return;

      const resolved =
        resolveSessionAssetSrc([audioPath]) ??
        (audioPath.startsWith('/session-assets/') ? audioPath : null);
      if (!resolved) {
        return;
      }

      try {
        const audioBuffer = await fetchArrayBufferWithSignedHeaders(resolved);
        queueTTSAudio(audioBuffer);
      } catch (err) {
        console.error('[playTTSAudioFromUrl] Error:', err);
      }
    },
    [isTTSPlaying, queueTTSAudio]
  );

  const voiceLanguage = useMemo(() => normalizeLanguageCode(i18n.language), [i18n.language]);

  const fillerPhrases = useMemo(() => {
    // First check if agent has custom filler phrases
    if (Array.isArray(agent?.fillerPhrases) && agent.fillerPhrases.length > 0) {
      return agent.fillerPhrases
        .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
        .map(item => item.trim());
    }
    // Fall back to i18n translations
    const raw = t('voice.fillers', { returnObjects: true }) as unknown;
    if (Array.isArray(raw)) {
      return raw
        .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
        .map(item => item.trim());
    }
    if (typeof raw === 'string' && raw.trim().length > 0) {
      return [raw.trim()];
    }
    return [];
  }, [agent?.fillerPhrases, i18n.language, t]);

  const pickFillerPhrase = useCallback((): string | null => {
    if (fillerPhrases.length === 0) {
      return null;
    }
    if (fillerPhrases.length === 1) {
      return fillerPhrases[0];
    }
    const lastIndex = lastFillerIndexRef.current;
    let nextIndex = lastIndex;
    for (let i = 0; i < 3 && nextIndex === lastIndex; i += 1) {
      nextIndex = Math.floor(Math.random() * fillerPhrases.length);
    }
    if (nextIndex === lastIndex) {
      nextIndex = (lastIndex + 1) % fillerPhrases.length;
    }
    lastFillerIndexRef.current = nextIndex;
    return fillerPhrases[nextIndex] ?? null;
  }, [fillerPhrases]);

  const fillerLanguage = useMemo(() => {
    const supported = ['en', 'es', 'fr', 'de'] as const;
    if (supported.includes(voiceLanguage as (typeof supported)[number])) {
      return voiceLanguage as (typeof supported)[number];
    }
    return 'en';
  }, [voiceLanguage]);

  // Generate a stable fallback session ID for voice mode if no session exists yet
  // This ensures voice approval and other features work even before a chat session is created
  // Note: Uses plain UUID - session state is created lazily when first message is sent
  const fallbackVoiceSessionId = useMemo(() => crypto.randomUUID(), []);

  // Effective session ID for voice recording - MUST always have a value
  const voiceSessionId = currentSession?.id ?? sessionId ?? fallbackVoiceSessionId;
  const voiceServerLoopEnabled = ENABLE_VOICE_SERVER_LOOP;

  // Selected audio input device for voice recording
  const [selectedAudioDeviceId, setSelectedAudioDeviceId] = useState<string | undefined>(
    () => getStoredAudioDevice() ?? undefined
  );
  const handleAudioDeviceSelect = useCallback((deviceId: string) => {
    setSelectedAudioDeviceId(deviceId);
    storeAudioDevice(deviceId);
    setShowAudioDeviceMenu(false);
  }, []);

  // Audio device menu state for header mic button
  const [showAudioDeviceMenu, setShowAudioDeviceMenu] = useState(false);
  const [audioDevices, setAudioDevices] = useState<Array<{ deviceId: string; label: string }>>([]);
  const audioDeviceMenuRef = useRef<HTMLDivElement>(null);
  const headerMicButtonRef = useRef<HTMLButtonElement>(null);

  // Load available audio devices
  const loadAudioDevices = useCallback(async () => {
    try {
      // Request permission first to get device labels
      await navigator.mediaDevices.getUserMedia({ audio: true }).then(stream => {
        stream.getTracks().forEach(track => track.stop());
      });
      const allDevices = await navigator.mediaDevices.enumerateDevices();
      const audioInputs = allDevices
        .filter(d => d.kind === 'audioinput')
        .map(d => ({
          deviceId: d.deviceId,
          label: d.label || `Microphone ${d.deviceId.substring(0, 8)}`,
        }));
      setAudioDevices(audioInputs);
    } catch (error) {
      console.error('Failed to enumerate audio devices:', error);
    }
  }, []);

  // Close audio device menu when clicking outside
  useEffect(() => {
    if (!showAudioDeviceMenu) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (
        audioDeviceMenuRef.current &&
        !audioDeviceMenuRef.current.contains(e.target as Node) &&
        headerMicButtonRef.current &&
        !headerMicButtonRef.current.contains(e.target as Node)
      ) {
        setShowAudioDeviceMenu(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [showAudioDeviceMenu]);

  // Preload audio devices on mount so tooltip shows selected device
  useEffect(() => {
    if (windowed) {
      loadAudioDevices();
    }
  }, [windowed, loadAudioDevices]);

  const {
    recordingState,
    audioLevel: micAudioLevel,
    startRecording,
    stopRecording,
    setIdle,
    error: voiceError,
    speakerSegments,
    llmResponse, // Streaming LLM response text from voice server loop
    // WebSocket lifecycle (independent of mic)
    isWebSocketConnected,
    isWebSocketTTSPlaying, // TTS streaming via WebSocket (separate from file-based TTS)
    connectWebSocket,
    disconnectWebSocket,
  } = useAudioRecorder({
    sessionId: voiceSessionId, // Always has a value now (fallback generated if needed)
    agentId, // Required prop - validation is done in handleMicrophoneClick
    agentName: agent?.name ?? agentId, // For intent classification context
    deviceId: selectedAudioDeviceId, // User-selected microphone
    debug: false,
    // Disable audio in main window when overlay handles it
    disabled: !windowed && hasElectronOverlay,
    isTTSPlaying, // Pause audio capture while TTS is playing to avoid echo
    enableIntentClassification: isVoiceMode, // ASR correction + noise filtering in avatar mode
    serverLoop: voiceServerLoopEnabled,
    wakeWords: agent?.wakeWords, // Wake words from agent config for voice activation
    onTranscription: text => {
      const trimmed = text.trim();
      // Ignore empty or very short transcriptions (likely noise/silence)
      if (!trimmed || trimmed.length < 2) {
        return;
      }
      if (partialCommitTimerRef.current !== null) {
        window.clearTimeout(partialCommitTimerRef.current);
        partialCommitTimerRef.current = null;
      }
      bargeInUntilRef.current = 0;
      setVoiceTranscription(trimmed);
      // Start timer to fade out transcription after 5 seconds
      if (voiceTranscriptionTimerRef.current) {
        clearTimeout(voiceTranscriptionTimerRef.current);
      }
      voiceTranscriptionTimerRef.current = setTimeout(() => {
        setVoiceTranscription(null);
      }, 5000);
      // Clear previous assistant response when new transcription comes in
      setVoiceAssistantResponse(null);
      const normalizedFinal = normalizeSpokenText(trimmed);
      const earlyCommit = earlyCommitRef.current;
      if (earlyCommit) {
        const normalizedEarly = normalizeSpokenText(earlyCommit.text);
        if (
          Date.now() - earlyCommit.timestamp < 5000 &&
          (normalizedFinal.startsWith(normalizedEarly) ||
            normalizedEarly.startsWith(normalizedFinal))
        ) {
          earlyCommitRef.current = null;
          return;
        }
      }
      // Send transcription to chat API (same as typing and pressing Enter)
      if (!voiceServerLoopEnabled) {
        void sendVoiceMessage(trimmed);
      }
    },
    onPartialTranscription: text => {
      const trimmed = text.trim();
      if (!trimmed) {
        return;
      }
      setVoiceTranscription(trimmed);
      // Clear fade timer while user is still speaking (partials coming in)
      if (voiceTranscriptionTimerRef.current) {
        clearTimeout(voiceTranscriptionTimerRef.current);
        voiceTranscriptionTimerRef.current = null;
      }
      lastPartialRef.current = trimmed;
      if (partialCommitTimerRef.current !== null) {
        window.clearTimeout(partialCommitTimerRef.current);
        partialCommitTimerRef.current = null;
      }
      if (!shouldEndpointPartial(trimmed)) {
        return;
      }
      partialCommitTimerRef.current = window.setTimeout(() => {
        partialCommitTimerRef.current = null;
        if (lastPartialRef.current !== trimmed) {
          return;
        }
        if (Date.now() < bargeInUntilRef.current) {
          return;
        }
        earlyCommitRef.current = { text: trimmed, timestamp: Date.now() };
        setVoiceAssistantResponse(null);
        if (!voiceServerLoopEnabled) {
          void sendVoiceMessage(trimmed);
        }
      }, EARLY_ENDPOINT_DEBOUNCE_MS);
    },
    onTTSAudio: buffer => {
      queueTTSAudio(buffer);
    },
    onEvent: event => {
      // Handle interrupt - stop TTS only, don't abort session
      // Session abort is controlled by intent validation on the backend
      // (voice-interrupt-handler.ts validates if user actually wants to stop)
      if (event.type === 'interrupt') {
        bargeInUntilRef.current = Date.now() + 2000;
        autoSpeakQueueRef.current = [];
        autoSpeakBufferRef.current = '';
        if (partialCommitTimerRef.current !== null) {
          window.clearTimeout(partialCommitTimerRef.current);
          partialCommitTimerRef.current = null;
        }
        earlyCommitRef.current = null;
        stopTTSPlayback();
        // DON'T call abortStreaming() - session continues running
        // Backend will validate if the transcription is a real stop command
        // via intent manager before triggering session_stop
        setVoiceAssistantResponse(null);
      }

      // Handle validated stop command from LLM intent classification
      if (event.type === 'session_stop_command') {
        void abortStreaming();
      }

      // Handle voice approval result from server
      if (event.type === 'voice_approval_result') {
        // Show the spoken response in the dialog
        if (event.spokenResponse) {
          setVoiceAssistantResponse(event.spokenResponse);
        }
        // Refresh pending approvals since they may have changed
        // The approval service will emit events that update the UI
      }

      // Handle session paused (waiting for tool approval)
      if (event.type === 'session_paused') {
        // Set pending approval from WebSocket data (for voice mode / overlay window)
        // This is needed because the overlay may not receive SSE events
        const pausedData = (event as { data?: SessionPausedAction }).data;
        if (pausedData && pausedData.id) {
          console.log(
            '[ChatDialog] Voice WS session_paused - setting pendingToolApproval:',
            pausedData.id
          );
          setPendingToolApproval(pausedData);
        } else {
          // Fallback: just show message if no data
          setVoiceAssistantResponse('Waiting for approval...');
        }
      }

      // Handle filtered transcriptions (noise, background speech, etc.)
      // Just ignore silently - could add UI feedback later if needed

      // Handle wake word listening state changes
      if (event.type === 'wake_word_listening') {
        setIsWakeWordListening(event.active === true);
      }

      // Handle wake word detected - stop wake word listening, start processing
      if (event.type === 'wake_word_detected') {
        setIsWakeWordListening(false);
      }
    },
  });

  // Combined TTS state: true if either file-based TTS or WebSocket TTS is playing
  // This is critical for avatar animations, thinking state, and filler phrase timing
  const effectiveTTSPlaying = isTTSPlaying || isWebSocketTTSPlaying;

  useEffect(() => {
    // Only play TTS from tool executions in avatar mode
    if (!isVoiceMode) {
      return;
    }
    const executions = currentSession?.toolExecutions ?? [];
    const hasSpeakToolExecution = executions.some(execution => {
      if (!execution) return false;
      const source = (execution.metadata as Record<string, unknown> | undefined)?.source;
      const isUiTool = source === 'user' || source === 'ui';
      if (isUiTool) {
        return false;
      }
      const reason = execution.arguments?.x_aglit_tool_reason;
      if (typeof reason === 'string' && reason.trim().startsWith('UI:')) {
        return false;
      }
      return Boolean(resolveSpeakAudioFromExecution(execution));
    });
    if (hasSpeakToolExecution) {
      autoSpeakDisabledRef.current = true;
    }
    for (const execution of executions) {
      if (!execution?.id || playedSpeakAudioRef.current.has(execution.id)) {
        continue;
      }
      const audioInfo = resolveSpeakAudioFromExecution(execution);
      if (!audioInfo || !audioInfo.audioPath || audioInfo.playedLocally) {
        continue;
      }
      if (Date.now() < bargeInUntilRef.current) {
        continue;
      }
      if (fillerActiveRef.current) {
        stopTTSPlayback();
        fillerActiveRef.current = false;
      }
      if (audioInfo.streamed) {
        continue;
      }
      playedSpeakAudioRef.current.add(execution.id);
      // Set phoneme schedule for lip sync before playing audio
      if (audioInfo.phonemes && audioInfo.phonemes.length > 0) {
        console.log(
          '[ChatDialog] Setting phoneme schedule:',
          audioInfo.phonemes.length,
          'phonemes'
        );
        setCurrentPhonemeSchedule(audioInfo.phonemes);
      }
      void playTTSAudioFromUrl(audioInfo.audioPath);
    }
  }, [currentSession?.toolExecutions, isVoiceMode, playTTSAudioFromUrl, stopTTSPlayback]);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const prevSessionIdRef = useRef<string | null>(null);
  const [pendingAttachment, setPendingAttachment] = useState<PendingAttachmentState | null>(null);
  const [appPickerDialogOpen, setAppPickerDialogOpen] = useState(false);
  const activeSessionId = sessionId ?? agentId;
  const layoutAgentId = currentSession?.agentId ?? agentId;
  useEffect(() => {
    if (!onSessionIdChange) {
      return;
    }
    onSessionIdChange(currentSession?.id ?? null);
  }, [currentSession?.id, onSessionIdChange]);

  useEffect(() => {
    autoSpeakDisabledRef.current = false;
    autoSpeakQueueRef.current = [];
    autoSpeakBufferRef.current = '';
    lastStreamingOutputRef.current = '';
    lastPartialRef.current = '';
    earlyCommitRef.current = null;
    if (partialCommitTimerRef.current !== null) {
      window.clearTimeout(partialCommitTimerRef.current);
      partialCommitTimerRef.current = null;
    }
  }, [currentSession?.id, isVoiceMode]);

  // Persist voice mode when toggling avatar mode
  const isVoiceModeInitializedRef = useRef(false);
  const lastPersistedVoiceModeRef = useRef<{ sessionId: string; voiceMode: boolean } | null>(null);
  useEffect(() => {
    // Only persist if we have a valid session
    const targetSessionId = currentSession?.id ?? sessionId ?? null;
    if (!targetSessionId || !agentId) {
      return;
    }

    // Skip if this is the initial render AND we're in chat mode (default)
    // But DO persist if starting in voice mode
    if (!isVoiceModeInitializedRef.current) {
      isVoiceModeInitializedRef.current = true;
      if (!isVoiceMode) {
        // Starting in chat mode (default) - no need to persist
        return;
      }
      // Starting in voice mode - fall through to persist
    }

    // Skip if we already persisted this exact value for this session
    if (
      lastPersistedVoiceModeRef.current?.sessionId === targetSessionId &&
      lastPersistedVoiceModeRef.current?.voiceMode === isVoiceMode
    ) {
      return;
    }

    // Track this toggle to avoid UI flicker from session context reload
    voiceModeOverrideRef.current = { value: isVoiceMode, timestamp: Date.now() };
    lastPersistedVoiceModeRef.current = { sessionId: targetSessionId, voiceMode: isVoiceMode };

    // Fire-and-forget tool call to persist voice mode (uses correct backend routing)
    void executeTool({
      toolName: 'p1_chat',
      args: {
        action: 'set_voice_mode',
        sessionId: targetSessionId,
        agentId,
        voiceMode: isVoiceMode,
      },
      agentId,
      x_aglit_tool_reason: 'UI: Update voice mode',
    }).catch(error => {
      console.warn('⚠️ [ChatDialog] Error persisting voice mode:', error);
    });
  }, [isVoiceMode, agentId, currentSession?.id, sessionId]);

  // Notify parent of mode changes (used by remote chat to persist default mode)
  useEffect(() => {
    onModeChange?.(isVoiceMode ? 'voice' : 'text');
  }, [isVoiceMode, onModeChange]);

  // Restore voice mode from session context when switching sessions
  const prevVoiceModeSessionRef = useRef<string | null>(null);
  useEffect(() => {
    const activeSessionId = currentSession?.id ?? null;
    const previousSessionId = prevVoiceModeSessionRef.current;
    const override = voiceModeOverrideRef.current;

    // Only run when session actually changes
    if (activeSessionId === previousSessionId) {
      return;
    }

    // Prefer recent override (e.g., just toggled) to avoid UI flicker
    if (override && Date.now() - override.timestamp < 10_000) {
      // Skip reset - recent override
    } else {
      voiceModeOverrideRef.current = null;
      // Don't auto-restore voice mode from session context - only enable on explicit user action
      // Reset to text mode when switching sessions (unless explicitly in voice mode)
      if (
        previousSessionId &&
        previousSessionId !== activeSessionId &&
        isVoiceMode &&
        mode !== 'voice'
      ) {
        setIsVoiceMode(false);
      }
    }

    prevVoiceModeSessionRef.current = activeSessionId;
  }, [currentSession?.id, currentSession?.sessionContext?.voiceMode, isVoiceMode]);

  // Voice WebSocket and recording management for avatar mode
  // Consolidated into a single effect to avoid race conditions
  // - In main window with Electron overlay: do nothing, overlay handles voice
  // - In overlay window: start recording (which connects WS + mic)
  // - In main window without overlay: just connect WS for text input
  const prevIsAvatarModeRef = useRef(isVoiceMode);
  useEffect(() => {
    const wasAvatarMode = prevIsAvatarModeRef.current;
    prevIsAvatarModeRef.current = isVoiceMode;
    const isEnteringAvatarMode = !wasAvatarMode && isVoiceMode;

    // Main window with Electron overlay: let overlay handle voice exclusively
    if (!windowed && hasElectronOverlay) {
      if (isWebSocketConnected) {
        disconnectWebSocket();
      }
      return;
    }

    if (isEnteringAvatarMode) {
      // Entering avatar mode
      if (windowed && recordingState === 'idle') {
        // Overlay window: start recording (connects WS + mic)
        startRecording().catch(() => {
          setIsVoiceMode(false);
        });
      } else if (!isWebSocketConnected) {
        // Main window or recording already active: just connect WS
        void connectWebSocket();
      }
    } else if (!isVoiceMode && isWebSocketConnected) {
      // Leaving avatar mode: disconnect
      disconnectWebSocket();
    }
  }, [
    isVoiceMode,
    recordingState,
    startRecording,
    windowed,
    hasElectronOverlay,
    isWebSocketConnected,
    connectWebSocket,
    disconnectWebSocket,
  ]);

  // Focus-based voice pause/resume for overlay windows
  // Only the focused overlay window should have active voice recording
  useEffect(() => {
    if (!windowed) return; // Only applies to overlay windows

    const api = (
      window as {
        avatarOverlayAPI?: { onFocusChange?: (cb: (focused: boolean) => void) => () => void };
      }
    ).avatarOverlayAPI;

    if (!api?.onFocusChange) return;

    const unsubscribe = api.onFocusChange((focused: boolean) => {
      if (!isVoiceMode) return; // Only manage voice when in avatar mode

      if (focused) {
        // Window gained focus - trigger greeting animation and resume voice
        setGreetingTrigger(prev => prev + 1);
        if (!isWebSocketConnected && recordingState === 'idle') {
          startRecording().catch(console.error);
        }
      } else {
        // Window lost focus - pause voice
        if (isWebSocketConnected || recordingState !== 'idle') {
          stopRecording();
          disconnectWebSocket();
        }
      }
    });

    return unsubscribe;
  }, [
    windowed,
    isVoiceMode,
    isWebSocketConnected,
    recordingState,
    startRecording,
    stopRecording,
    disconnectWebSocket,
  ]);

  // Sync llmResponse from voice server loop to voiceAssistantResponse for avatar display
  useEffect(() => {
    if (llmResponse && isVoiceMode) {
      setVoiceAssistantResponse(llmResponse);
    }
  }, [llmResponse, isVoiceMode]);

  // Performance monitoring
  usePerformanceMonitor('ChatDialog');
  const isDesktopLayout = layout === 'desktop';
  const inlineMode = isPublicLayout || Boolean(props.inlineModeOverride) || windowed;
  const [exampleCarouselVariant, setExampleCarouselVariant] = useState<'default' | 'compact'>(
    windowed ? 'compact' : 'default'
  );

  const timelineItems = useMemo(
    () => buildTimelineItems(currentSession, Boolean(props.hideToolEvents)),
    [currentSession, props.hideToolEvents]
  );

  const collapsedReasoningItems = useMemo(
    () => collapseAssistantTimelineItems(timelineItems),
    [timelineItems]
  );

  const latestAssistantMessage = useMemo(
    () => getLatestAssistantMessage(timelineItems),
    [timelineItems]
  );

  const exampleChipsVisible = useMemo(() => {
    // Hide when loading/thinking (applies to all modes including avatar)
    if (loading) {
      return false;
    }
    // Hide when streaming response
    if (streamingOutput && streamingOutput.length > 0) {
      return false;
    }
    // In avatar mode, show example chips when idle (no timeline items)
    if (isVoiceMode) {
      return timelineItems.length === 0;
    }
    return timelineItems.length === 0;
  }, [isVoiceMode, loading, streamingOutput, timelineItems.length]);

  const hasActiveToolExecution = useMemo(
    () =>
      (currentSession?.toolExecutions ?? []).some(
        execution =>
          (execution?.metadata as Record<string, unknown> | undefined)?.isExecuting === true
      ),
    [currentSession?.toolExecutions]
  );

  // Removed: Filler phrase pre-caching was causing 10+ API calls at startup
  // TTS is now generated on-demand (takes ~0.5s per phrase after warmup)

  useEffect(() => {
    if (!effectiveTTSPlaying) {
      fillerActiveRef.current = false;
    }
  }, [effectiveTTSPlaying]);

  useEffect(() => {
    if (!isVoiceMode || fillerPhrases.length === 0) {
      if (fillerTimerRef.current !== null) {
        window.clearTimeout(fillerTimerRef.current);
        fillerTimerRef.current = null;
      }
      return;
    }

    const isUserSpeaking = recordingState === 'recording' && micAudioLevel > 0.05;
    const shouldConsiderFiller =
      !effectiveTTSPlaying && !isUserSpeaking && (loading || hasActiveToolExecution);

    if (!shouldConsiderFiller) {
      if (fillerTimerRef.current !== null) {
        window.clearTimeout(fillerTimerRef.current);
        fillerTimerRef.current = null;
      }
      return;
    }

    const now = Date.now();
    if (now - fillerCooldownRef.current < FILLER_COOLDOWN_MS) {
      return;
    }

    if (fillerTimerRef.current !== null) {
      return;
    }

    fillerTimerRef.current = window.setTimeout(() => {
      fillerTimerRef.current = null;
      if (!shouldConsiderFiller) {
        return;
      }
      const elapsed = Date.now() - fillerCooldownRef.current;
      if (elapsed < FILLER_COOLDOWN_MS) {
        return;
      }
      const phrase = pickFillerPhrase();
      if (!phrase || !agentId) {
        return;
      }
      fillerCooldownRef.current = Date.now();
      fillerActiveRef.current = true;
      void executeTool({
        toolName: 'p1_avatar',
        args: {
          action: 'speak',
          text: phrase,
          language: fillerLanguage,
          voice: ttsVoice,
          use_cached: true,
        },
        x_aglit_tool_reason: 'UI: Voice filler playback',
        agentId,
      }).then(result => {
        if (!result.success || !result.data) {
          fillerActiveRef.current = false;
          return;
        }
        const data = result.data as { audioPath?: string; streamed?: boolean };
        if (data.audioPath && data.streamed !== true) {
          void playTTSAudioFromUrl(data.audioPath);
        } else {
          fillerActiveRef.current = false;
        }
      });
    }, FILLER_TRIGGER_DELAY_MS);

    return () => {
      if (fillerTimerRef.current !== null) {
        window.clearTimeout(fillerTimerRef.current);
        fillerTimerRef.current = null;
      }
    };
  }, [
    agentId,
    fillerPhrases,
    hasActiveToolExecution,
    isVoiceMode,
    effectiveTTSPlaying,
    loading,
    micAudioLevel,
    pickFillerPhrase,
    recordingState,
    ttsVoice,
    fillerLanguage,
    playTTSAudioFromUrl,
  ]);

  // NOTE: Auto-speak for streaming text is now handled by VoiceChatContainer's
  // sentence-chunking logic, which provides lower latency by speaking sentences
  // as they stream in. This effect only clears refs when not in avatar mode.
  useEffect(() => {
    if (!isVoiceMode) {
      lastStreamingOutputRef.current = '';
      autoSpeakBufferRef.current = '';
    }
  }, [isVoiceMode]);

  const [collapsedMessages, setCollapsedMessages] = useState<Record<string, boolean>>({});
  const [expandedTools, setExpandedTools] = useState<Set<number>>(new Set());
  const [expandedArgs, setExpandedArgs] = useState<Set<number>>(new Set());

  // Clear avatar approval dialog when exiting avatar mode
  useEffect(() => {
    if (!isVoiceMode && showAvatarApprovalDialog) {
      setShowAvatarApprovalDialog(false);
    }
  }, [isVoiceMode, showAvatarApprovalDialog]);

  const introSpokenRef = useRef(false);
  const autoSpeakStartRef = useRef(false);
  const [activeStreamId, setActiveStreamId] = useState<string | null>(initialActiveStreamId);
  const [minimizedStreamIds, setMinimizedStreamIds] = useState<Set<string>>(() => new Set());

  // Set active stream ID from prop when opening from overlay stream click
  useEffect(() => {
    if (initialActiveStreamId && isOpen) {
      setActiveStreamId(initialActiveStreamId);
    }
  }, [initialActiveStreamId, isOpen]);
  // Start frame timestamp for expanded live stream (used when clicking proof to jump to specific frame)
  const [expandedStreamStartFrame, setExpandedStreamStartFrame] = useState<number | null>(null);
  const [layoutHydrated, setLayoutHydrated] = useState(false);
  const pendingExpandedStreamRef = useRef<string | null>(null);
  const lastPersistedLayoutRef = useRef<string>('');

  useEffect(() => {
    setLayoutHydrated(false);
    lastPersistedLayoutRef.current = '';
    if (!sessionId || !layoutAgentId) {
      setMinimizedStreamIds(new Set());
      pendingExpandedStreamRef.current = null;
      return;
    }

    // Layout state persistence removed; start with defaults.
    setMinimizedStreamIds(new Set());
    pendingExpandedStreamRef.current = null;
    setLayoutHydrated(true);
  }, [sessionId, layoutAgentId]);
  const [isToolDialogOpen, setIsToolDialogOpen] = useState(false);
  const [todoDialogSignal, setTodoDialogSignal] = useState(0);
  const [todoSelectedExecution, setTodoSelectedExecution] = useState<ToolExecutionRecord | null>(
    null
  );
  const [isAssistantReasoningOpen, setIsAssistantReasoningOpen] = useState(false);
  const [assistantReasoningMessages, setAssistantReasoningMessages] = useState<
    AssistantChainMessage[] | null
  >(null);
  const [assistantReasoningTargetKey, setAssistantReasoningTargetKey] = useState<string | null>(
    null
  );
  const assistantReasoningScrollRef = useRef<HTMLDivElement | null>(null);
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
      typeof pendingAttachment.name === 'string' && pendingAttachment.name.trim().length > 0
        ? pendingAttachment.name.trim()
        : null;
    const name = rawName ?? pendingAttachment.file.name ?? 'attachment';
    const sizeLabel =
      Number.isFinite(pendingAttachment.size) && pendingAttachment.size
        ? formatFileSize(pendingAttachment.size)
        : null;
    return {
      name,
      sizeLabel,
      icon: pendingAttachment.appIcon ?? null,
      subtitle: pendingAttachment.windowName ?? pendingAttachment.appName ?? null,
    };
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
    const shouldCompact = compactByContainer || compactByViewport;

    setExampleCarouselVariant(prev => {
      const next = shouldCompact ? 'compact' : 'default';
      return prev === next ? prev : next;
    });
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
  const placeholderHints = useMemo(
    () => CHAT_INPUT_PLACEHOLDER_HINTS.map(item => item.trim()).filter(item => item.length > 0),
    []
  );
  const currentExamplePhrase = useIntervalRotation(placeholderHints, 8000);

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
    const raw = currentSession?.sessionContext?.providerSettings?.chatProvider ?? null;
    if (!raw) return null;
    const normalized = typeof raw === 'string' ? normalizeProviderInput(raw) : raw;
    return providerDisplayLabel(normalized);
  }, [currentSession?.sessionContext?.providerSettings?.chatProvider]);

  const sessionConfigSummary = useMemo(() => {
    const sessionProviderSettings = currentSession?.sessionContext?.providerSettings ?? null;
    const hasSessionProviderSettings =
      Boolean(sessionProviderSettings?.chatProvider) ||
      Boolean(sessionProviderSettings?.chatModel) ||
      Boolean(sessionProviderSettings?.visionProvider) ||
      Boolean(sessionProviderSettings?.visionModel);

    let normalizedProvider: ReturnType<typeof normalizeProviderInput> | null = null;
    let providerValue: string | null = null;
    let modelValue: string | null = null;
    let normalizedVisionProvider: ReturnType<typeof normalizeProviderInput> | null = null;
    let visionProviderValue: string | null = null;
    let visionModelValue: string | null = null;

    if (hasSessionProviderSettings) {
      normalizedProvider =
        typeof sessionProviderSettings?.chatProvider === 'string'
          ? normalizeProviderInput(sessionProviderSettings.chatProvider)
          : null;
      providerValue = providerDisplayLabel(normalizedProvider ?? null);
      modelValue = sessionProviderSettings?.chatModel ?? 'Not recorded';

      normalizedVisionProvider =
        typeof sessionProviderSettings?.visionProvider === 'string'
          ? normalizeProviderInput(sessionProviderSettings.visionProvider)
          : null;
      visionProviderValue = providerDisplayLabel(normalizedVisionProvider ?? null) || 'Unknown';
      visionModelValue = sessionProviderSettings?.visionModel ?? 'Not recorded';
    } else {
      // Fall back to agent config, then system defaults for chat provider/model if session doesn't have it yet
      const agentChatProvider = agent?.providerSettings?.chatProvider;
      // If agent uses 'system' provider, treat as if not set (fall through to system defaults)
      const effectiveAgentProvider =
        (agentChatProvider as string) === 'system' ? null : agentChatProvider;
      const rawProvider = effectiveAgentProvider ?? systemChatProvider;
      normalizedProvider =
        typeof rawProvider === 'string' ? normalizeProviderInput(rawProvider) : rawProvider;
      providerValue = providerDisplayLabel(normalizedProvider ?? null);

      // Only use agent's chat model if the agent also specifies its own provider (not 'system').
      const agentChatModel = effectiveAgentProvider ? agent?.providerSettings?.chatModel : null;
      modelValue =
        agentChatModel ??
        (normalizedProvider
          ? (getDefaultModelForProvider(normalizedProvider) ?? 'Not recorded')
          : 'Not recorded');

      // Fall back to agent config, then system defaults for vision provider/model if session doesn't have it yet
      const agentVisionProvider = agent?.providerSettings?.visionProvider;
      const effectiveAgentVisionProvider =
        (agentVisionProvider as string) === 'system' ? null : agentVisionProvider;
      const rawVisionProvider = effectiveAgentVisionProvider ?? systemVisionProvider;
      normalizedVisionProvider =
        typeof rawVisionProvider === 'string'
          ? normalizeProviderInput(rawVisionProvider)
          : rawVisionProvider;
      visionProviderValue = providerDisplayLabel(normalizedVisionProvider ?? null);

      // Same logic for vision model: only use agent's model if agent specifies its own provider
      const agentVisionModel = effectiveAgentVisionProvider
        ? agent?.providerSettings?.visionModel
        : null;
      visionModelValue =
        agentVisionModel ??
        (normalizedVisionProvider
          ? (getDefaultVisionModelForProvider(normalizedVisionProvider) ?? 'Not recorded')
          : 'Not recorded');
    }

    const rawAgentVersion =
      currentSession?.sessionContext?.agentVersion ??
      (hasSessionProviderSettings ? null : agent?.version) ??
      null;
    const agentVersionValue = rawAgentVersion !== null ? String(rawAgentVersion) : null;
    const agentNameValue = agent?.name ?? currentSession?.agentName ?? agentId;
    return {
      provider: providerValue,
      providerRaw: normalizedProvider ?? null,
      model: modelValue,
      visionProvider: visionProviderValue || 'Unknown',
      visionProviderRaw: normalizedVisionProvider ?? null,
      visionModel: visionModelValue ?? 'Not recorded',
      agentVersion: agentVersionValue,
      agentName: agentNameValue,
    };
  }, [agent, agentId, currentSession, sessionId, systemChatProvider, systemVisionProvider]);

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

  // Send agent info to overlay when active
  useEffect(() => {
    if (!avatarOverlayActive) return;

    const electronAPI = (
      window as unknown as {
        electronAPI?: {
          avatarMode?: {
            sendAgentInfo?: (
              agentId: string,
              info: { name: string; introductionPhrases?: string[]; examplePhrases?: string[] }
            ) => Promise<{ success: boolean }>;
          };
        };
      }
    ).electronAPI;

    const sendAgentInfo = electronAPI?.avatarMode?.sendAgentInfo;
    if (sendAgentInfo) {
      // Wait for agent data to be loaded before sending
      // The effect will re-run when agent.name changes
      if (!agent?.name) {
        console.log('[ChatDialog] Waiting for agent data to load before sending agent info');
        return;
      }

      // Delay to ensure overlay React has mounted and registered listeners
      const timeoutId = setTimeout(() => {
        const effectiveIntroPhrases = suggestedPhrases?.introductionPhrase
          ? [suggestedPhrases.introductionPhrase, ...(agent?.introductionPhrases ?? [])]
          : (agent?.introductionPhrases ?? []);
        console.log('[ChatDialog] Sending agent info to overlay:', {
          agentId,
          name: resolvedAgentName,
          introductionPhrases: effectiveIntroPhrases.length,
        });
        sendAgentInfo(agentId, {
          name: resolvedAgentName,
          introductionPhrases: effectiveIntroPhrases,
          examplePhrases: examplePhrases ?? [],
        }).catch(err => {
          console.warn('[ChatDialog] Failed to send agent info:', err);
        });
      }, 500); // Increased delay to 500ms
      return () => clearTimeout(timeoutId);
    }
  }, [
    avatarOverlayActive,
    agentId,
    resolvedAgentName,
    agent?.name,
    agent?.introductionPhrases,
    suggestedPhrases?.introductionPhrase,
    examplePhrases,
  ]);

  const sessionForTimeline = useMemo(
    () =>
      currentSession ??
      createPlaceholderSession({
        agentId,
        agentName: resolvedAgentName,
      }),
    [agentId, currentSession, resolvedAgentName]
  );

  const agentVersion = useMemo(() => {
    if (agent?.version != null) return agent.version;
    if (typeof currentSession?.sessionContext?.agentVersion === 'number') {
      return currentSession.sessionContext.agentVersion;
    }
    return null;
  }, [agent?.version, currentSession?.sessionContext?.agentVersion]);

  const metadataTooltip = useMemo(() => {
    const segments: string[] = [];
    if (providerLabel) {
      segments.push(`Provider: ${providerLabel}`);
    }
    const chatModel = currentSession?.sessionContext?.providerSettings?.chatModel;
    if (chatModel) {
      segments.push(`Model: ${chatModel}`);
    }
    if (typeof agentVersion === 'number') {
      segments.push(`Version: v${agentVersion}`);
    }
    if (toolNames.length > 0) {
      segments.push(`Tools:\n${toolNames.map(name => `• ${name}`).join('\n')}`);
    }
    return segments.length > 0 ? segments.join('\n\n') : null;
  }, [
    agentVersion,
    currentSession?.sessionContext?.providerSettings?.chatModel,
    providerLabel,
    toolNames,
  ]);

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
      // Show user message in avatar mode (like voice transcription)
      if (isVoiceMode && suggestion.trim()) {
        if (lastUserMessageTimerRef.current) {
          clearTimeout(lastUserMessageTimerRef.current);
        }
        setLastUserMessage(suggestion.trim());
        // Clear after 5 seconds
        lastUserMessageTimerRef.current = setTimeout(() => {
          setLastUserMessage(null);
        }, 5000);
      }
      // Use handleExamplePhraseClick which auto-submits the message
      handleExamplePhraseClick(suggestion);
    },
    [handleExamplePhraseClick, isVoiceMode]
  );

  const handleAvatarApproveTool = useCallback(() => {
    if (!effectivePendingApproval) {
      return;
    }
    const manualActionId =
      effectivePendingApproval.type === 'manual'
        ? (effectivePendingApproval.manualActions?.[0]?.id ?? undefined)
        : undefined;
    void handleApproveTool(effectivePendingApproval.id, {
      pendingApproval: effectivePendingApproval,
      manualActionId,
    });
  }, [effectivePendingApproval, handleApproveTool]);

  const handleAvatarRejectTool = useCallback(() => {
    if (!effectivePendingApproval) {
      return;
    }
    if (effectivePendingApproval.type === 'manual') {
      const manualActionId =
        effectivePendingApproval.manualActions?.[1]?.id ??
        effectivePendingApproval.manualActions?.[0]?.id;
      void handleApproveTool(effectivePendingApproval.id, {
        pendingApproval: effectivePendingApproval,
        manualActionId: manualActionId ?? undefined,
      });
      return;
    }
    setShowRejectReasonDialog(true);
  }, [effectivePendingApproval, handleApproveTool]);

  const handleAvatarViewApprovalDetails = useCallback(() => {
    if (!effectivePendingApproval) {
      return;
    }
    setDismissedApprovalId(null);
    setShowAvatarApprovalDialog(true);
  }, [effectivePendingApproval]);

  // Called when avatar finishes walking in and is ready for intro phrase
  // The intro phrase selection and TTS is now handled inside VoiceChatContainer
  const handleAvatarIntroReady = useCallback(() => {
    // Intro phrases are now handled in VoiceChatContainer
  }, []);

  const avatarApprovalLoadingState = useMemo(() => {
    const pendingId = effectivePendingApproval?.id ?? null;
    if (!pendingId) {
      return { isApproving: false, isRejecting: false };
    }
    return {
      isApproving: approvingToolId === pendingId,
      isRejecting: rejectingToolId === pendingId,
    };
  }, [approvingToolId, effectivePendingApproval?.id, rejectingToolId]);

  // Callback for viewing a tool execution from todo proof
  // Opens the corresponding live stream at the frame where the tool was executed
  const handleViewProof = useCallback(
    (proof: SessionTodoProof) => {
      // Look up the execution to get timestamp for frame correlation
      const execution = currentSession?.toolExecutions?.find(e => e.id === proof.id);
      let executionTimestamp: number | null = null;
      if (execution?.timestamp) {
        executionTimestamp =
          execution.timestamp instanceof Date
            ? execution.timestamp.getTime()
            : typeof execution.timestamp === 'number'
              ? execution.timestamp
              : null;
      }

      // First check if proof has streamId persisted (for session reload)
      let targetStreamId: string | null = null;

      if (proof.streamId) {
        const stream = liveStreams.find(s => s.streamId === proof.streamId);
        if (stream) {
          targetStreamId = stream.streamId;
        }
      }

      // Fall back to looking up via tool execution's _meta.windowId
      if (!targetStreamId && execution) {
        const meta = (execution as Record<string, unknown>)._meta as
          | Record<string, unknown>
          | undefined;
        const windowId = meta?.windowId as string | undefined;
        if (windowId) {
          const stream = liveStreams.find(s => s.streamId === windowId);
          if (stream) {
            targetStreamId = stream.streamId;
          }
        }
      }

      if (targetStreamId) {
        // Set start frame timestamp to jump to the proof execution's frame
        setExpandedStreamStartFrame(executionTimestamp);
        // Open the stream
        setActiveStreamId(targetStreamId);
        setMinimizedStreamIds(prev => {
          if (!prev.has(targetStreamId!)) return prev;
          const next = new Set(prev);
          next.delete(targetStreamId!);
          return next;
        });
      } else {
        console.warn('[ChatDialog] No stream found for proof:', proof.id);
      }
    },
    [currentSession?.toolExecutions, liveStreams]
  );

  const handleReasoningStreamPreview = useCallback(
    (streamId: string, frameTimestamp?: number | null) => {
      if (!streamId) {
        return;
      }
      setExpandedStreamStartFrame(typeof frameTimestamp === 'number' ? frameTimestamp : null);
      setActiveStreamId(streamId);
      setMinimizedStreamIds(prev => {
        if (!prev.has(streamId)) {
          return prev;
        }
        const next = new Set(prev);
        next.delete(streamId);
        return next;
      });
    },
    [setActiveStreamId, setExpandedStreamStartFrame, setMinimizedStreamIds]
  );

  const findAssistantReasoningTarget = useCallback(
    (targetKey?: string | null): AssistantChainMessage | null => {
      if (!collapsedReasoningItems.length) {
        return null;
      }
      if (targetKey) {
        const match = collapsedReasoningItems.find(
          entry =>
            entry.type === 'message' &&
            entry.data?.role === 'assistant' &&
            buildAssistantMessageKey(entry.data as AssistantChainMessage) === targetKey
        );
        if (match) {
          return match.data as AssistantChainMessage;
        }
      }
      for (let i = collapsedReasoningItems.length - 1; i >= 0; i -= 1) {
        const entry = collapsedReasoningItems[i];
        if (entry.type === 'message' && entry.data?.role === 'assistant') {
          return entry.data as AssistantChainMessage;
        }
      }
      return null;
    },
    [collapsedReasoningItems]
  );

  const refreshAssistantReasoningMessages = useCallback(
    (targetKey?: string | null) => {
      const target = findAssistantReasoningTarget(targetKey);
      if (!target) {
        setAssistantReasoningMessages(null);
        return null;
      }
      const chain = buildAssistantDialogChain(target);
      setAssistantReasoningMessages(prev =>
        prev && areAssistantChainsEqual(prev, chain) ? prev : chain
      );
      setAssistantReasoningTargetKey(buildAssistantMessageKey(target));
      return target;
    },
    [findAssistantReasoningTarget]
  );

  const handleOpenVoiceReasoningDialog = useCallback(() => {
    const target = refreshAssistantReasoningMessages(assistantReasoningTargetKey);
    // Always open the dialog, even during filler/thinking state when no target exists yet
    // If no messages, set an empty array so the dialog still renders (shows loading/empty state)
    if (!target) {
      setAssistantReasoningMessages([]);
    }
    setIsAssistantReasoningOpen(true);
    requestAnimationFrame(() => {
      const node = assistantReasoningScrollRef.current;
      if (node) {
        node.scrollTop = node.scrollHeight;
      }
    });
  }, [assistantReasoningTargetKey, refreshAssistantReasoningMessages]);

  useEffect(() => {
    if (!isAssistantReasoningOpen) {
      return;
    }
    const target = refreshAssistantReasoningMessages(assistantReasoningTargetKey);
    if (!target) {
      setIsAssistantReasoningOpen(false);
    }
  }, [
    assistantReasoningTargetKey,
    isAssistantReasoningOpen,
    refreshAssistantReasoningMessages,
    collapsedReasoningItems,
  ]);

  useEffect(() => {
    if (!isVoiceMode && isAssistantReasoningOpen) {
      setIsAssistantReasoningOpen(false);
    }
  }, [isAssistantReasoningOpen, isVoiceMode]);

  // Callback for viewing tool execution dialog from todo Done pill
  const handleViewToolExecution = useCallback(
    (executionId: string) => {
      const execution = currentSession?.toolExecutions?.find(e => e.id === executionId);
      if (execution) {
        setTodoSelectedExecution(execution);
        setIsToolDialogOpen(true);
      } else {
        console.warn('[ChatDialog] No execution found for id:', executionId);
      }
    },
    [currentSession?.toolExecutions]
  );

  // Callback for cancelling a todo item (marks as not possible with "Cancelled by user" reason)
  const handleCancelTodo = useCallback(
    async (todoId: string) => {
      const targetAgentId = currentSession?.agentId ?? agentId;
      const targetSessionId = currentSession?.id ?? sessionId;

      if (!targetAgentId || !targetSessionId) {
        console.warn('[ChatDialog] Cannot cancel todo: missing agentId or sessionId');
        return;
      }

      try {
        const result = await systemTools.todo(
          {
            action: 'mark_done',
            todoId,
            cancelledType: 'other',
            cancelledReason: 'Cancelled by user',
          },
          'User cancelled todo item',
          {
            agentId: targetAgentId,
            sessionId: targetSessionId,
            source: 'user',
            hiddenFromConversation: true,
            userInitiated: true,
          }
        );
        if (!result.success) {
          throw new Error(result.error || 'Failed to cancel todo');
        }
      } catch (error) {
        console.error('[ChatDialog] Failed to cancel todo:', error);
        showError('Failed to cancel task. Please try again.');
      }
    },
    [agentId, currentSession?.agentId, currentSession?.id, sessionId, showError]
  );

  const handlePublish = useCallback(async () => {
    if (!currentSession?.agentId && !agentId) {
      showError('Unable to load agent details for publishing.');
      return;
    }
    setPublishLoading(true);
    try {
      const targetAgentId = currentSession?.agentId ?? agentId;
      const result = await executeTool({
        toolName: 'p1_agent',
        args: { action: 'get', agentId: targetAgentId },
        x_aglit_tool_reason: `UI: Get agent ${targetAgentId}`,
      });
      const agentData = result.data?.agent;
      if (!result.success || !agentData?.id) {
        throw new Error(result.error || 'Failed to load agent');
      }
      setPublishApiAgent(agentData as ApiAgent & { id: string });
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
      await executeTool({
        toolName: 'p1_system',
        args: { action: 'stop_session', sessionId: targetSessionId },
        x_aglit_tool_reason: 'UI: Stop chat session',
        agentId: agentIdentifier ?? undefined,
      }).catch(error => {
        console.warn(`⚠️ Failed to cancel session ${targetSessionId}:`, error);
      });

      // Close browser, terminal, and desktop app resources for this session via profile tools
      const closeTasks: Promise<unknown>[] = [];

      // Close browser resources for this session
      if (sessionProfileIds.browserProfileId) {
        closeTasks.push(
          systemTools
            .browserProfile(
              {
                action: 'close_resources',
                profileId: sessionProfileIds.browserProfileId,
                sessionId: targetSessionId,
              },
              'Closing browser resources for session'
            )
            .catch(error => {
              console.warn('⚠️ Failed to close browser resources:', error);
            })
        );
      }

      // Close terminal resources for this session
      if (sessionProfileIds.terminalProfileId) {
        closeTasks.push(
          systemTools
            .terminalProfile(
              {
                action: 'close_resources',
                profileId: sessionProfileIds.terminalProfileId,
                sessionId: targetSessionId,
              },
              'Closing terminal resources for session'
            )
            .catch(error => {
              console.warn('⚠️ Failed to close terminal resources:', error);
            })
        );
      }

      // Close desktop app resources for this session
      if (sessionProfileIds.desktopAppProfileId) {
        closeTasks.push(
          systemTools
            .desktopProfile(
              { action: 'close_resources', profileId: sessionProfileIds.desktopAppProfileId },
              'Closing desktop app resources for session'
            )
            .catch(error => {
              console.warn('⚠️ Failed to close desktop app resources:', error);
            })
        );
      }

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
    agent?.id,
    agentId,
    sessionId,
    sessionProfileIds,
    showError,
  ]);

  const handleSaveChatTitle = useCallback(
    async (newTitle: string) => {
      const targetSessionId = currentSession?.id ?? sessionId ?? null;
      const trimmedTitle = newTitle.trim();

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
        const result = await executeTool({
          toolName: 'p1_chat',
          args: { action: 'rename', sessionId: targetSessionId, agentId, title: trimmedTitle },
          agentId,
          x_aglit_tool_reason: 'UI: Rename chat session',
        });
        if (!result.success) {
          throw new Error(result.error || 'Failed to rename chat');
        }
        await reconnectSession();
        await refreshSessionHistory(undefined, agentId).catch(() => {});
      } catch (error) {
        console.error('❌ Failed to rename chat:', error);
        showError('Failed to rename chat.');
      } finally {
        setRenameSubmitting(false);
      }
    },
    [agentId, currentSession?.id, refreshSessionHistory, reconnectSession, sessionId, showError]
  );

  const handleAutoApproveChange = useCallback(
    async (enabled: boolean) => {
      const targetSessionId = currentSession?.id ?? sessionId ?? null;
      const previous = autoApproveTools;
      // Optimistically update local state to avoid UI lag/flicker
      setAutoApproveTools(enabled);
      autoApproveOverrideRef.current = { value: enabled, timestamp: Date.now() };

      if (!targetSessionId) {
        // No session yet, just update local state (will be synced when session starts)
        return;
      }

      try {
        const result = await executeTool({
          toolName: 'p1_chat',
          args: {
            action: 'set_agent_mode',
            sessionId: targetSessionId,
            agentId,
            autoApproveTools: enabled,
          },
          agentId,
          x_aglit_tool_reason: 'UI: Update agent mode',
        });
        if (!result.success) {
          throw new Error(result.error || 'Failed to update agent mode');
        }
        // Keep the override fresh so session context hydration doesn't flip the UI mid-flight
        autoApproveOverrideRef.current = { value: enabled, timestamp: Date.now() };

        // If enabling agent mode and there's a pending tool approval, approve it automatically
        // This handles the case where the backend might not consume the pending approval immediately
        if (enabled && pendingToolApproval) {
          void handleApproveTool(pendingToolApproval.id);
        }
      } catch (error) {
        console.error('❌ Failed to update agent mode:', error);
        // Roll back optimistic local change
        setAutoApproveTools(previous);
        autoApproveOverrideRef.current = { value: previous, timestamp: Date.now() };
      }
    },
    [
      agentId,
      autoApproveTools,
      currentSession?.id,
      sessionId,
      pendingToolApproval,
      handleApproveTool,
    ]
  );

  const handleAvatarApproveAllTools = useCallback(() => {
    void handleAutoApproveChange(true);
  }, [handleAutoApproveChange]);

  const handleDeleteChat = useCallback(async () => {
    const targetSessionId = currentSession?.id ?? sessionId ?? null;
    if (!targetSessionId) {
      showError('Session has not started yet.');
      return;
    }

    try {
      setDeleteSubmitting(true);
      await abortStreaming();
      const result = await executeTool({
        toolName: 'p1_chat',
        args: { action: 'delete', sessionId: targetSessionId, agentId },
        agentId,
        x_aglit_tool_reason: 'UI: Delete chat session',
      });
      if (!result.success) {
        throw new Error(result.error || 'Failed to delete chat');
      }
      await refreshSessionHistory(undefined, agentId).catch(() => {});
      setDeleteDialogOpen(false);

      // Call the onChatDeleted callback if provided (for navigation handling)
      if (onChatDeleted) {
        onChatDeleted();
      } else {
        resetAndClose();
      }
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
    onChatDeleted,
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
      provider: providerLabel ?? 'unknown',
      model: currentSession.sessionContext?.providerSettings?.chatModel ?? 'default',
      session: exportSession,
    };
  }, [currentSession, providerLabel]);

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
    }
  }, [exportJson, currentSession]);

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

  // Session status from SSE store
  const sessionStatusKey = currentSession?.id ?? sessionId ?? initialSession?.id ?? null;
  const sessionEnded = useSessionStreamingStore(state =>
    sessionStatusKey ? Boolean(state.endedSessions[sessionStatusKey]) : false
  );

  // isSessionActiveFlag determines when the session appears "active" for UI elements like
  // thinking banner, glow effect, and stop button. Includes pending tool approvals since
  // the session is paused but still technically active when waiting for user input.
  const isSessionActiveFlag =
    isChatActive || loading || Boolean(pendingToolApproval) || hasStreamingOutput;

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

    const trimmedMessage = message.trim();
    let attachmentPayload: AttachmentPayload | null = null;

    if (pendingAttachment) {
      try {
        const base64 = await readAttachmentAsBase64(pendingAttachment.file);
        attachmentPayload = {
          ...pendingAttachment,
          name: pendingAttachment.name || pendingAttachment.file.name || 'attachment',
          mimeType:
            pendingAttachment.mimeType || pendingAttachment.file.type || 'application/octet-stream',
          size: pendingAttachment.size ?? pendingAttachment.file.size,
          base64,
          localUri: pendingAttachment.previewUrl ?? undefined,
        };
      } catch (error) {
        console.error('❌ [ChatDialog] Failed to read attachment:', error);
        showError('Failed to prepare attachment. Please try attaching the file again.');
        return;
      }
    }

    if (trimmedMessage.includes('67')) {
      setWaveSignal(prev => prev + 1);
    }

    // Show user message briefly in avatar mode (like voice transcription)
    if (isVoiceMode && trimmedMessage) {
      // Clear any existing timer
      if (lastUserMessageTimerRef.current) {
        clearTimeout(lastUserMessageTimerRef.current);
      }
      setLastUserMessage(trimmedMessage);
      // Clear after 5 seconds
      lastUserMessageTimerRef.current = setTimeout(() => {
        setLastUserMessage(null);
      }, 5000);
    }

    setUserMessageSentCounter(prev => prev + 1);
    // Clear attachment immediately for responsive UI feedback - payload is already captured
    clearPendingAttachment();
    await handleSendMessage(attachmentPayload ? { attachment: attachmentPayload } : undefined);
  }, [
    canSend,
    message,
    handleSendMessage,
    clearPendingAttachment,
    pendingAttachment,
    pendingAttachmentSummary,
    readAttachmentAsBase64,
    showError,
    isVoiceMode,
  ]);

  const handleQueue = useCallback(async () => {
    await handleQueueMessage();
  }, [handleQueueMessage]);

  const handleOpenTodoDialog = useCallback(() => {
    setTodoDialogSignal(prev => prev + 1);
  }, []);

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
        const trimmedName =
          typeof file.name === 'string' && file.name.trim().length > 0 ? file.name.trim() : null;
        return {
          file,
          previewUrl,
          name: trimmedName ?? 'attachment',
          mimeType: file.type || 'application/octet-stream',
          size: file.size,
        };
      });
      if (ENABLE_SESSION_DEBUG_LOGS) {
        sessionDebugLog('📎 Selected file (attachment stub):', file.name, file.type, file.size);
      }
      event.target.value = '';
    },
    [showError]
  );

  const handleSelectAppClick = useCallback(() => {
    setAppPickerDialogOpen(true);
  }, []);

  const handleScreenshotCaptured = useCallback(
    (screenshot: CapturedScreenshot) => {
      // Convert the base64 screenshot to a File object
      const byteCharacters = atob(screenshot.data);
      const byteNumbers = new Array(byteCharacters.length);
      for (let i = 0; i < byteCharacters.length; i++) {
        byteNumbers[i] = byteCharacters.charCodeAt(i);
      }
      const byteArray = new Uint8Array(byteNumbers);
      const blob = new Blob([byteArray], { type: screenshot.mimeType });

      // Create a filename based on the app name and window title
      const timestamp = Date.now();
      const baseAppName =
        typeof screenshot.appName === 'string' && screenshot.appName.trim()
          ? screenshot.appName.trim()
          : 'App';
      const sanitizedAppName = baseAppName.replace(/[^a-zA-Z0-9]/g, '-');
      const filename = `${sanitizedAppName}-screenshot-${timestamp}.png`;

      const file = new File([blob], filename, { type: screenshot.mimeType });

      // Check file size
      if (file.size > MAX_ATTACHMENT_BYTES) {
        showError(
          `Screenshot is too large (${formatFileSize(file.size)}). Maximum size is ${formatFileSize(MAX_ATTACHMENT_BYTES)}.`
        );
        return;
      }

      // Set as pending attachment
      setPendingAttachment(prev => {
        if (prev?.previewUrl) {
          URL.revokeObjectURL(prev.previewUrl);
        }
        const previewUrl = URL.createObjectURL(file);
        const normalizedAppId =
          typeof screenshot.appId === 'string' && screenshot.appId.trim().length > 0
            ? screenshot.appId.trim()
            : undefined;
        const normalizedAppName =
          typeof screenshot.appName === 'string' && screenshot.appName.trim().length > 0
            ? screenshot.appName.trim()
            : undefined;
        const normalizedWindowId =
          typeof screenshot.windowId === 'string' && screenshot.windowId.trim().length > 0
            ? screenshot.windowId.trim()
            : undefined;
        const normalizedWindowName = (() => {
          if (
            typeof screenshot.windowName === 'string' &&
            screenshot.windowName.trim().length > 0
          ) {
            return screenshot.windowName.trim();
          }
          if (
            typeof screenshot.windowTitle === 'string' &&
            screenshot.windowTitle.trim().length > 0
          ) {
            return screenshot.windowTitle.trim();
          }
          return undefined;
        })();
        const normalizedAppIcon =
          typeof screenshot.appIcon === 'string' && screenshot.appIcon.trim().length > 0
            ? screenshot.appIcon
            : undefined;

        const attachment: PendingAttachmentState = {
          file,
          previewUrl,
          name: filename,
          mimeType: screenshot.mimeType,
          size: file.size,
        };

        if (normalizedAppId) {
          attachment.appId = normalizedAppId;
        }
        if (normalizedAppName) {
          attachment.appName = normalizedAppName;
        }
        if (normalizedWindowId) {
          attachment.windowId = normalizedWindowId;
        }
        if (normalizedWindowName) {
          attachment.windowName = normalizedWindowName;
        }
        if (normalizedAppIcon) {
          attachment.appIcon = normalizedAppIcon;
        }

        return attachment;
      });

      if (ENABLE_SESSION_DEBUG_LOGS) {
        sessionDebugLog(
          '📸 Captured app screenshot:',
          screenshot.appName,
          screenshot.windowTitle,
          file.size
        );
      }
    },
    [showError]
  );

  const handleMicrophoneClick = useCallback(async () => {
    if (recordingState === 'idle') {
      // Validate agentId before starting voice chat
      if (!agentId || agentId.trim().length === 0) {
        console.error('❌ [handleMicrophoneClick] Cannot start voice chat - no agentId');
        showError('Cannot start voice chat: No agent selected');
        return;
      }

      try {
        // Enter avatar mode and start live voice pipeline
        // The pipeline handles: Mic → VAD → STT → LLM → TTS → Speaker
        setIsVoiceMode(true);
        // Persist preference so next session opens in voice mode (fire-and-forget)
        setPreferredUIMode('voice').catch(err => {
          console.warn('[ChatDialog] Failed to persist UI mode preference:', err);
        });
        setVoiceTranscription(null);
        if (voiceTranscriptionTimerRef.current) {
          clearTimeout(voiceTranscriptionTimerRef.current);
          voiceTranscriptionTimerRef.current = null;
        }
        // In windowed mode, start recording here. In main window, the session overlay handles audio.
        if (windowed) {
          await startRecording();
        }
      } catch (error) {
        console.error('❌ Failed to start live chat:', error);
        showError(`Failed to start live chat: ${error}`);
        setIsVoiceMode(false);
      }
      return;
    }

    // Handle both recording and connecting states - clicking should exit avatar mode
    if (recordingState === 'recording' || recordingState === 'connecting') {
      // User clicked stop - exit live voice mode
      try {
        await stopRecording();
        stopTTSPlayback();
        setVoiceTranscription(null);
        if (voiceTranscriptionTimerRef.current) {
          clearTimeout(voiceTranscriptionTimerRef.current);
          voiceTranscriptionTimerRef.current = null;
        }
        setIsVoiceMode(false);
        // Persist preference so next session opens in text mode (fire-and-forget)
        setPreferredUIMode('text').catch(err => {
          console.warn('[ChatDialog] Failed to persist UI mode preference:', err);
        });
      } catch (error) {
        console.error('❌ Failed to stop live chat:', error);
        setIsVoiceMode(false);
      } finally {
        setIdle();
      }
    }
  }, [
    agentId,
    agent?.introductionPhrases,
    playTTSAudioFromUrl,
    recordingState,
    startRecording,
    stopRecording,
    stopTTSPlayback,
    setIdle,
    showError,
    voiceSessionId,
    windowed,
    setPreferredUIMode,
  ]);

  // Simple mic toggle for windowed mode - currently unused but may be needed later
  // See useAudioRecorder for mic control
  void recordingState; // Prevent unused warning

  useEffect(() => {
    if (!isOpen) {
      autoSpeakStartRef.current = false;
      return;
    }

    // Only auto-start voice when explicitly opened in voice mode
    // Don't reset isVoiceMode here - it may have been restored from session context
    if (mode !== 'voice') {
      autoSpeakStartRef.current = false;
      return;
    }

    // Wait for agentId to be loaded before auto-starting voice chat
    if (!agentId || agentId.trim().length === 0) {
      return;
    }

    if (!autoSpeakStartRef.current && recordingState === 'idle') {
      autoSpeakStartRef.current = true;
      void handleMicrophoneClick();
    }
  }, [agentId, handleMicrophoneClick, isOpen, mode, recordingState]);

  // Handler for header mic button - toggles mute state, doesn't exit avatar mode
  const handleHeaderMicToggle = useCallback(async () => {
    if (isMicMuted || recordingState === 'idle') {
      // Unmute / Resume recording
      try {
        setIsMicMuted(false);
        await startRecording();
      } catch (error) {
        console.error('Failed to resume recording:', error);
      }
    } else if (recordingState === 'recording' || recordingState === 'connecting') {
      // Mute (stop sending audio but stay in avatar mode)
      try {
        setIsMicMuted(true);
        await stopRecording();
      } catch (error) {
        console.error('Failed to mute recording:', error);
      }
    }
  }, [isMicMuted, recordingState, startRecording, stopRecording]);

  // Handler to exit avatar mode
  const handleExitAvatarMode = useCallback(() => {
    setIsVoiceMode(false);
    setIsMicMuted(false); // Reset mute state when exiting
    if (recordingState === 'recording') {
      stopRecording();
      stopTTSPlayback();
    }
    setIdle();
    setVoiceTranscription(null);
    introSpokenRef.current = false;
  }, [recordingState, stopRecording, stopTTSPlayback, setIdle]);

  // Handler to pop out to overlay window
  const handlePopOutToOverlay = useCallback(() => {
    const electronAPI = (
      window as unknown as {
        electronAPI?: {
          avatarMode?: {
            enable?: (
              agentId: string,
              sessionId: string | null,
              mode: 'text' | 'voice',
              initialData?: {
                agentName?: string;
                introductionPhrases?: string[];
                examplePhrases?: string[];
              }
            ) => Promise<{ success: boolean; windowKey?: string }>;
          };
        };
      }
    ).electronAPI;

    if (electronAPI?.avatarMode?.enable) {
      console.log('[ChatDialog] Popping out to overlay:', agentId, mode);
      electronAPI.avatarMode
        .enable(agentId, sessionId ?? null, mode, {
          agentName: agent?.name,
          introductionPhrases: suggestedPhrases?.introductionPhrase
            ? [suggestedPhrases.introductionPhrase, ...(agent?.introductionPhrases ?? [])]
            : agent?.introductionPhrases,
          examplePhrases: examplePhrases,
        })
        .then(result => {
          if (result.success) {
            console.log('[ChatDialog] Overlay enabled, windowKey:', result.windowKey);
            setAvatarOverlayActive(true);
          }
        })
        .catch(err => {
          console.warn('[ChatDialog] Failed to pop out to overlay:', err);
        });
    }
  }, [
    agentId,
    sessionId,
    mode,
    agent?.name,
    agent?.introductionPhrases,
    suggestedPhrases?.introductionPhrase,
    examplePhrases,
  ]);

  useEffect(() => {
    if (!isOpen) {
      setSettingsDialogOpen(false);
      setSettingsDialogTab('details');
      setConfigSection('session');
    }
  }, [isOpen]);

  // Sort streams by recency (most recent annotation/activity first)
  const hideUserActionsFromAgent = !shareUserActionsWithAgent;

  // Deduplicate streams by streamId
  const orderedStreams = useMemo(() => {
    // Deduplicate by streamId (defensive check)
    const seenStreamIds = new Set<string>();
    const dedupedStreams = liveStreams.filter(stream => {
      if (seenStreamIds.has(stream.streamId)) {
        console.warn(`[ChatDialog] Duplicate streamId detected: ${stream.streamId}`);
        return false;
      }
      seenStreamIds.add(stream.streamId);
      return true;
    });

    const normalizedStreams: typeof liveStreams = [];
    const windowKeyIndex = new Map<string, number>();
    dedupedStreams.forEach(stream => {
      const rawWindowId =
        typeof stream.windowId === 'string'
          ? stream.windowId.trim()
          : typeof stream.windowId === 'number'
            ? String(stream.windowId)
            : '';
      const appKey =
        typeof stream.appId === 'string' && stream.appId.trim().length > 0
          ? stream.appId.trim()
          : 'unknown';
      const windowKey = rawWindowId ? `${appKey}::${rawWindowId}` : null;
      if (!windowKey) {
        normalizedStreams.push(stream);
        return;
      }
      const existingIndex = windowKeyIndex.get(windowKey);
      if (existingIndex === undefined) {
        windowKeyIndex.set(windowKey, normalizedStreams.length);
        normalizedStreams.push(stream);
        return;
      }
      const existingStream = normalizedStreams[existingIndex];
      const existingRecency = resolveStreamEntryRecency(existingStream);
      const candidateRecency = resolveStreamEntryRecency(stream);
      if (candidateRecency > existingRecency) {
        normalizedStreams[existingIndex] = stream;
      }
    });

    const sorted = normalizedStreams.sort((a, b) => {
      const aTime = resolveStreamEntryRecency(a);
      const bTime = resolveStreamEntryRecency(b);
      return bTime - aTime;
    });
    chatDialogStreamLog('[ChatDialog] orderedStreams', {
      count: sorted.length,
      streamIds: sorted.map(s => s.streamId),
    });
    return sorted;
  }, [liveStreams]);

  const deferredOrderedStreams = useDeferredValue(orderedStreams);

  // Handle pending expanded stream
  useEffect(() => {
    const pendingStreamId = pendingExpandedStreamRef.current;
    if (!pendingStreamId) {
      return;
    }
    const match = orderedStreams.find(s => s.streamId === pendingStreamId);
    if (match) {
      chatDialogStreamLog('[ChatDialog] Setting activeStreamId', {
        streamId: match.streamId,
      });
      setActiveStreamId(match.streamId);
      pendingExpandedStreamRef.current = null;
    }
  }, [orderedStreams]);

  // Filter out minimized streams for the dock
  const visibleStreams = useMemo(() => {
    const streams = deferredOrderedStreams.filter(s => !minimizedStreamIds.has(s.streamId));
    chatDialogStreamLog('[ChatDialog] visibleStreams', {
      total: orderedStreams.length,
      visible: streams.length,
      minimizedIds: Array.from(minimizedStreamIds.values()),
    });
    return streams;
  }, [deferredOrderedStreams, minimizedStreamIds, orderedStreams.length]);

  const minimizedStreams = useMemo(
    () => deferredOrderedStreams.filter(s => minimizedStreamIds.has(s.streamId)),
    [deferredOrderedStreams, minimizedStreamIds]
  );

  // Transform to simplified format for LiveStreamDock
  // LiveStreamWindow handles empty/loading states internally
  const dockStreams = useMemo(
    () =>
      visibleStreams.map(stream => ({
        sessionId: sessionId!,
        streamId: stream.streamId,
      })),
    [visibleStreams, sessionId]
  );

  // Persist layout state
  useEffect(() => {
    if (!layoutHydrated || !sessionId || !layoutAgentId) {
      return;
    }
    const minimizedIds = Array.from(minimizedStreamIds.values());
    const payload: StoredStreamLayoutState = {
      minimized: minimizedIds.length > 0 ? minimizedIds : undefined,
      expanded: activeStreamId,
    };
    const serialized = JSON.stringify({
      minimized: payload.minimized ?? [],
      expanded: payload.expanded ?? null,
    });
    if (lastPersistedLayoutRef.current === serialized) {
      return;
    }
    lastPersistedLayoutRef.current = serialized;
  }, [layoutHydrated, sessionId, layoutAgentId, minimizedStreamIds, activeStreamId]);

  const dockStreamsAvailable = visibleStreams.length > 0;
  const hasMinimizedStreams = minimizedStreams.length > 0;

  // Stop button: show when session is active or loading
  const stopAvailable = !sessionEnded && (isChatActive || loading || Boolean(pendingToolApproval));

  // Log sidebar visibility changes
  useEffect(() => {
    if (!ENABLE_SESSION_DEBUG_LOGS) {
      return;
    }
    sessionDebugLog(() => [
      '[ChatDialog] Stream dock visibility changed:',
      {
        sessionId: activeSessionId,
        totalStreams: orderedStreams.length,
        visibleStreams: visibleStreams.length,
        minimizedStreams: minimizedStreams.length,
        dockStreamsAvailable,
        streams: orderedStreams.map(s => ({
          streamId: s.streamId,
          appId: s.appId,
          status: s.status,
        })),
      },
    ]);
  }, [
    activeSessionId,
    orderedStreams.length,
    visibleStreams.length,
    minimizedStreams.length,
    dockStreamsAvailable,
    orderedStreams,
  ]);

  const [viewportSize, setViewportSize] = useState({ width: 0, height: 0 });
  useEffect(() => {
    const updateViewport = () => {
      if (typeof window === 'undefined') {
        return;
      }
      setViewportSize({ width: window.innerWidth, height: window.innerHeight });
    };

    const handleOrientationChange = () => {
      // Delay to allow dimensions to update after orientation change
      setTimeout(updateViewport, 100);
      setTimeout(updateViewport, 300);
    };

    updateViewport();
    window.addEventListener('resize', updateViewport);
    // Also listen for orientation changes (mobile)
    window.addEventListener('orientationchange', handleOrientationChange);
    return () => {
      window.removeEventListener('resize', updateViewport);
      window.removeEventListener('orientationchange', handleOrientationChange);
    };
  }, []);

  const viewportWidth = viewportSize.width;
  const viewportHeight = viewportSize.height;
  const isLandscapeLayout =
    viewportWidth > viewportHeight && viewportHeight > 0 && viewportHeight < 820;
  const isHeightTight = viewportHeight > 0 && viewportHeight < 860;
  // Side dock: when very wide, or when height is tight with moderate width (disabled in windowed mode)
  const showSideDock =
    !windowed &&
    dockStreamsAvailable &&
    (viewportWidth >= 1400 || (isHeightTight && viewportWidth >= 1100));
  // Floating docks for non-windowed wide layouts
  const showDesktopFloatingDock = showSideDock && isDesktopLayout;
  const showPublicFloatingDock = showSideDock && isPublicLayout;
  // Show top dock when side dock isn't shown (windowed mode uses floating dock instead)
  const showTopLiveStreamDock =
    showInlineLiveStreamDock && dockStreamsAvailable && !showSideDock && !windowed;

  const sendDisabled = !canSend;

  const handleOpenLiveStream = useCallback((_sessionIdArg: string, streamId: string) => {
    setActiveStreamId(streamId);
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
    setActiveStreamId(null);
    setExpandedStreamStartFrame(null);
  }, []);

  const handleMinimizeStream = useCallback((streamId: string) => {
    setActiveStreamId(prev => (prev === streamId ? null : prev));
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
    setActiveStreamId(prev => (prev === streamId ? null : prev));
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

  // Clear activeStreamId if the stream is no longer available
  useEffect(() => {
    if (!activeStreamId) {
      return;
    }
    const streamExists = liveStreams.some(stream => stream.streamId === activeStreamId);
    if (!streamExists && liveStreams.length > 0) {
      // Stream was removed, clear selection
      setActiveStreamId(null);
    }
  }, [activeStreamId, liveStreams]);

  // Listen for live stream expand/collapse events from tools
  useEffect(() => {
    if (!sessionId) {
      return;
    }

    const handleEvent = (e: CustomEvent<{ type: string; streamId?: string | null }>) => {
      if (e.detail?.type === 'live_stream_expand' && e.detail.streamId) {
        setActiveStreamId(e.detail.streamId);
        // Also remove from minimized if present
        setMinimizedStreamIds(prev => {
          if (!prev.has(e.detail.streamId!)) {
            return prev;
          }
          const next = new Set(prev);
          next.delete(e.detail.streamId!);
          return next;
        });
      } else if (e.detail?.type === 'live_stream_collapse') {
        setActiveStreamId(null);
        setExpandedStreamStartFrame(null);
      }
    };

    const eventName = `aglit-session-event-${sessionId}`;
    window.addEventListener(eventName as any, handleEvent as any);

    return () => {
      window.removeEventListener(eventName as any, handleEvent as any);
    };
  }, [sessionId]);

  // Get the active stream entry from the liveStreamStore for expanded view
  const activeStreamEntry = useMemo(() => {
    if (!sessionId || !activeStreamId) {
      return null;
    }
    return getStreamFromStore(sessionId, activeStreamId);
  }, [sessionId, activeStreamId, getStreamFromStore]);

  // Debug: Log when activeStreamId is set but entry is missing or has no frames
  useEffect(() => {
    if (activeStreamId && sessionId) {
      const entry = getStreamFromStore(sessionId, activeStreamId);
      if (!entry) {
        console.warn('[ChatDialog] Active stream not found in store:', {
          sessionId,
          activeStreamId,
          storeSessionKeys: Object.keys(useLiveStreamStore.getState().streams),
        });
      } else if (!entry.frames?.length) {
        console.warn('[ChatDialog] Active stream has no frames:', {
          sessionId,
          activeStreamId,
          streamId: entry.streamId,
          status: entry.status,
        });
      }
    }
  }, [activeStreamId, sessionId, getStreamFromStore]);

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

  const topDock = showTopLiveStreamDock ? (
    <div className="px-1 pt-2 sm:px-3 sm:pt-3">
      <LiveStreamDock
        streams={dockStreams}
        placement="top"
        onOpenStream={handleOpenLiveStream}
        onMinimizeStream={handleMinimizeStream}
        onCloseStream={handleCloseStream}
        className="w-full"
        forceVisible
      />
    </div>
  ) : null;

  // Floating stream dock for windowed mode (left side of overlay)
  // Debounced to prevent spam from frequent visibleStreams updates
  const lastStreamDockUpdateRef = useRef<{ streamIds: string[]; showing: boolean }>({
    streamIds: [],
    showing: false,
  });
  useEffect(() => {
    if (!windowed) return;

    const api = (
      window as {
        avatarOverlayAPI?: {
          showStreamDock?: (
            streams: Array<{ streamId: string; type: string; title?: string }>,
            streamData?: Record<string, unknown>
          ) => Promise<{ success: boolean }>;
          hideStreamDock?: () => Promise<{ success: boolean }>;
        };
      }
    ).avatarOverlayAPI;

    if (!api) return;

    const shouldShow = dockStreamsAvailable && visibleStreams.length > 0;
    const currentStreamIds = visibleStreams.map(s => s.streamId).sort();
    const lastStreamIds = lastStreamDockUpdateRef.current.streamIds;

    // Skip update if nothing changed (same streams, same show state)
    if (
      lastStreamDockUpdateRef.current.showing === shouldShow &&
      currentStreamIds.length === lastStreamIds.length &&
      currentStreamIds.every((id, i) => id === lastStreamIds[i])
    ) {
      return;
    }

    // Update tracking ref
    lastStreamDockUpdateRef.current = { streamIds: currentStreamIds, showing: shouldShow };

    if (shouldShow) {
      // Show/update the floating dock with current streams and their data
      const streamInfos = visibleStreams.map(s => ({
        streamId: s.streamId,
        type: 'visual',
        title: s.windowName || s.appName,
      }));
      // Build stream data record for initial render in dock window
      const streamData: Record<string, unknown> = {};
      for (const stream of visibleStreams) {
        streamData[stream.streamId] = stream;
      }
      void api.showStreamDock?.(streamInfos, streamData);
    } else {
      // Hide when no streams
      void api.hideStreamDock?.();
    }
  }, [windowed, dockStreamsAvailable, visibleStreams]);

  const mainPanelMaxHeightClass =
    isPublicLayout || windowed ? 'max-h-full' : 'max-h-[calc(100vh-96px)]';
  const chromeClasses = useCardChrome
    ? 'border border-slate-700/60 bg-slate-950/90 shadow-[0_35px_120px_rgba(14,84,143,0.45)]'
    : '';
  const overlayChromeClass = useOverlayChrome ? 'chat-dialog-overlay' : '';
  const mainPanelClasses = [
    'flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden',
    chromeClasses,
    overlayChromeClass,
    mainPanelMaxHeightClass,
    isWaveActive ? 'chat-dialog-wave' : '',
    containerClassName || '',
  ]
    .filter(Boolean)
    .join(' ')
    .trim();
  const effectiveSessionId = currentSession?.id ?? sessionId ?? null;
  const canUseSessionActions = Boolean(effectiveSessionId && allowSessionActions);

  const handleOpenSettingsDialog = useCallback(
    (targetTab?: ChatSessionSettingsTab) => {
      setSettingsDialogTab(targetTab ?? 'details');

      // In windowed mode, expand the window to fit the dialog better
      if (windowed) {
        const api = (
          window as {
            avatarOverlayAPI?: { resizeWindow?: (w: number, h: number) => Promise<unknown> };
          }
        ).avatarOverlayAPI;
        if (api?.resizeWindow) {
          // Expand to a larger size for the settings dialog
          console.log('[ChatDialog] Resizing window for settings dialog: 520x700');
          api
            .resizeWindow(520, 700)
            .then(result => {
              console.log('[ChatDialog] Resize result:', result);
            })
            .catch(err => {
              console.error('[ChatDialog] Resize error:', err);
            });
        } else {
          console.log('[ChatDialog] No resizeWindow API available');
        }
      }

      setSettingsDialogOpen(true);
    },
    [windowed]
  );

  const mainPanel = (
    <div className={mainPanelClasses}>
      {/* Draggable header bar for windowed mode */}
      {windowed && (
        <div
          className="h-2 w-full shrink-0"
          style={{ WebkitAppRegion: 'drag' } as React.CSSProperties}
        />
      )}
      {!hideHeader && !windowed ? (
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
          metadataTooltip={metadataTooltip}
          variant={headerVariant}
          onBack={isPublicLayout ? (onBack ?? undefined) : undefined}
          onOpenSettings={() => handleOpenSettingsDialog()}
          chatTitle={sessionTitle}
          onExpand={hasElectronOverlay ? handlePopOutToOverlay : undefined}
          isVoiceMode={isVoiceMode}
          isMicMuted={isMicMuted}
          onMicClick={handleHeaderMicToggle}
        />
      ) : null}

      {isPublicLayout && errorBanner ? (
        <div className="px-3 pt-3 sm:px-4">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-400/40 bg-amber-500/10 px-4 py-3 text-sm text-amber-100 shadow-sm">
            <div className="flex-1 text-left">{errorBanner}</div>
            <button
              type="button"
              onClick={() => clearErrorBanner()}
              className="inline-flex items-center justify-center rounded-full border border-transparent bg-transparent px-2 py-1 text-xs text-amber-100/70 hover:text-amber-50"
              aria-label="Dismiss banner"
            >
              ✕
            </button>
          </div>
        </div>
      ) : null}

      <div className="flex flex-1 min-h-0 flex-col">
        {topDock ? <div className="flex-none">{topDock}</div> : null}
        <div
          className={`flex flex-1 min-h-0 min-w-0 flex-col ${
            windowed
              ? 'px-1 pb-2'
              : isPublicLayout
                ? 'px-1 pt-2 pb-4 sm:px-3 sm:pb-4'
                : 'px-1 pt-3 pb-3 sm:px-3 sm:pb-3'
          }`}
        >
          <div className={`flex flex-1 min-h-0 flex-col ${windowed ? 'gap-0' : 'gap-3'}`}>
            {isVoiceMode ? (
              <div className={`flex flex-1 w-full ${windowed ? '' : 'min-h-[400px]'}`}>
                <VoiceChatContainer
                  sessionId={sessionIdForStreams ?? sessionId ?? ''}
                  isRecording={recordingState === 'recording'}
                  isProcessing={recordingState === 'processing'}
                  isTTSPlaying={effectiveTTSPlaying}
                  isLoading={loading}
                  audioLevel={effectiveTTSPlaying ? ttsAudioLevel : micAudioLevel}
                  micAudioLevel={micAudioLevel}
                  phonemeSchedule={currentPhonemeSchedule}
                  audioStartTime={ttsAudioStartTime}
                  streamingText={streamingOutput ?? undefined}
                  onExitAvatarMode={handleExitAvatarMode}
                  voiceTranscription={voiceTranscription}
                  lastUserMessage={lastUserMessage}
                  speakerSegments={speakerSegments}
                  voiceAssistantResponse={voiceAssistantResponse}
                  voiceError={voiceError}
                  agentName={resolvedAgentName}
                  suggestedFollowUps={followUpSuggestions}
                  onSuggestionSelect={handleFollowUpSuggestionClick}
                  pendingToolApproval={effectivePendingApproval}
                  isAgentModeEnabled={autoApproveTools}
                  isApproving={avatarApprovalLoadingState.isApproving}
                  isRejecting={avatarApprovalLoadingState.isRejecting}
                  onApprovePendingTool={handleAvatarApproveTool}
                  onRejectPendingTool={handleAvatarRejectTool}
                  onApproveAllTools={handleAvatarApproveAllTools}
                  onViewApprovalDetails={handleAvatarViewApprovalDetails}
                  onOpenReasoningDialog={handleOpenVoiceReasoningDialog}
                  onIntroReady={handleAvatarIntroReady}
                  introductionPhrases={
                    // Prepend suggested intro phrase (from finalize) if available
                    suggestedPhrases?.introductionPhrase
                      ? [suggestedPhrases.introductionPhrase, ...(agent?.introductionPhrases ?? [])]
                      : agent?.introductionPhrases
                  }
                  hasExistingMessages={timelineItems.some(item => item.data?.role === 'user')}
                  agentId={agentId}
                  voiceSessionId={voiceSessionId}
                  onPlayTTS={playTTSAudioFromUrl}
                  onStopTTS={stopTTSPlayback}
                  disableSpeechQueue={voiceServerLoopEnabled}
                  initialSceneState={(() => {
                    const sceneState = currentSession?.sessionContext?.sceneState;
                    if (sceneState) {
                      console.log('[ChatDialog] Passing initialSceneState to VoiceChatContainer:', {
                        sessionId: currentSession?.id,
                        objectCount: (sceneState as any)?.spawnedObjects?.length ?? 0,
                        hasBackground: !!(sceneState as any)?.background,
                        hasLighting: !!(sceneState as any)?.lighting,
                      });
                    }
                    return sceneState as any;
                  })()}
                  initialDialogContent={currentSession?.sessionContext?.lastDialogContent}
                  avatarModelOverride={agent?.providerSettings?.avatarModel}
                  avatarSceneOverride={agent?.providerSettings?.avatarScene}
                  compact={windowed}
                  liveStreams={liveStreams}
                  isWakeWordListening={isWakeWordListening}
                  triggerGreeting={greetingTrigger}
                />
              </div>
            ) : (
              <div
                ref={timelineContainerRef}
                className="flex flex-1 min-h-0 w-full overflow-hidden"
              >
                <TextChatTimeline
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
                  onRejectTool={toolId => handleRejectTool(toolId).then(() => undefined)}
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
                  onOpenApprovalDialog={
                    pendingToolApproval && dismissedApprovalId === pendingToolApproval.id
                      ? () => setDismissedApprovalId(null)
                      : undefined
                  }
                  isSessionActive={isSessionActiveFlag}
                  wasSessionManuallyStopped={Boolean(wasManuallyStoppedSession)}
                  liveStreams={liveStreams}
                  resolveStreamById={timelineStreamResolver ?? undefined}
                  onLiveStreamPreviewOpen={handleReasoningStreamPreview}
                  onAssistantDialogOpen={
                    sessionIdForStreams ? () => void reconnectSession() : undefined
                  }
                  isAgentModeEnabled={autoApproveTools}
                  onToggleAgentMode={() => {
                    void handleAutoApproveChange(!autoApproveTools);
                  }}
                  userMessageSentCounter={userMessageSentCounter}
                  showHiddenMessages={showHiddenMessages}
                  onOpenTodoDialog={handleOpenTodoDialog}
                  streamingText={streamingOutput}
                />
              </div>
            )}
          </div>
        </div>
      </div>

      <footer
        className={`flex-none border-t border-slate-800/60 bg-slate-900/80 pb-[env(safe-area-inset-bottom)] ${
          windowed
            ? 'px-2 py-2'
            : isPublicLayout
              ? 'px-3 sm:px-5 py-2 sm:py-3 flex flex-col justify-center gap-1'
              : 'px-3 sm:px-5 py-3 sm:py-4'
        }`}
      >
        {hasMinimizedStreams ? (
          <div className="flex flex-shrink-0 overflow-x-auto pb-2">
            <div className="flex flex-nowrap items-center gap-2 flex-shrink-0">
              {minimizedStreams.map(stream => {
                const isTerminal = stream.appId === 'terminal';
                // Use appName which is set for all streams (browsers use their app name like "Chrome")
                const streamLabel =
                  stream.windowName ||
                  stream.appName ||
                  (isTerminal
                    ? 'Terminal'
                    : stream.appId === 'desktop'
                      ? 'Desktop'
                      : stream.appId === 'file'
                        ? 'File'
                        : 'Stream');
                const StreamIcon = isTerminal ? TerminalIcon : Monitor;
                return (
                  <button
                    key={stream.streamId}
                    type="button"
                    onClick={() => handleRestoreStream(stream.streamId)}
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
        <ChatInputPanel
          providerOptions={[]}
          currentProvider={undefined}
          onProviderChange={undefined}
          isSending={loading || hydratingSession}
          isStreaming={loading || hydratingSession}
          showUnsafeWarning={false}
          followUpMessage={message}
          placeholder={placeholder}
          onMessageChange={setMessage}
          fileInputRef={fileInputRef}
          onFileSelect={handleFileSelect}
          onAttachmentClick={handleAttachmentClick}
          onSelectAppClick={handleSelectAppClick}
          attachedInput={pendingAttachmentSummary}
          onAttachmentRemove={clearPendingAttachment}
          onAbort={stopAvailable ? abortStreaming : undefined}
          onMicrophoneClick={handleMicrophoneClick}
          recordingState={recordingState}
          audioLevel={micAudioLevel}
          isVoiceMode={isVoiceMode}
          onSendClick={() => void handleSend()}
          followUpDisabled={sendDisabled}
          layout={inlineMode ? 'inline' : 'default'}
          suggestedFollowUps={followUpSuggestions}
          onSuggestionClick={handleFollowUpSuggestionClick}
          onQueueClick={handleQueue}
          onEnqueueClick={handleQueue}
          onQueuePendingMessage={handleQueuePendingMessage}
          queueDisabled={queueDisabled}
          queueing={queueing}
          queuedMessages={queuedMessages}
          queuedPendingCount={queuedPendingCount}
          isSessionActive={
            // Only queue if session is truly running - don't include `loading` which can stay
            // true after session ends. isChatActive comes from the store and accurately reflects
            // whether the session is actively processing.
            isChatActive || Boolean(pendingToolApproval)
          }
          toolExecutions={currentSession?.toolExecutions}
          liveStreams={liveStreams}
          resolveStreamById={timelineStreamResolver ?? undefined}
          sessionId={sessionIdForStreams}
          queueDialogSignal={todoDialogSignal}
          onViewProof={handleViewProof}
          onViewToolExecution={handleViewToolExecution}
          onCancelTodo={handleCancelTodo}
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

  const publicDockTop = Math.max(dockTopOffset, 0);

  const publicDockWidthPx = useMemo(() => {
    if (!showPublicFloatingDock) {
      return 0;
    }
    const widthRatio =
      viewportWidth >= 1800 ? 0.32 : viewportWidth >= 1400 ? 0.3 : isLandscapeLayout ? 0.34 : 0.27;
    const estimatedWidth = (viewportWidth || 0) * widthRatio;
    return Math.round(clampNumber(estimatedWidth, 320, 560));
  }, [showPublicFloatingDock, isLandscapeLayout, viewportWidth]);
  const publicDockPadding =
    showPublicFloatingDock && publicDockWidthPx > 0 ? publicDockWidthPx + 24 : 0;

  const dialogMaxHeightClass = isPublicLayout ? 'max-h-full' : 'max-h-[calc(100vh-64px)]';
  const baseDialogContentClass = `relative flex h-full flex-1 min-h-0 min-w-0 overflow-visible ${dialogMaxHeightClass}`;
  const desktopSidePaddingClass = showDesktopFloatingDock ? 'lg:pr-[420px]' : '';
  const publicSidePaddingClass = '';
  const dialogWidthPaddingClass = isPublicLayout
    ? 'w-full'
    : 'max-w-[1100px] w-full mx-auto px-6 sm:px-8';
  const dialogContentStyle =
    isPublicLayout && publicDockPadding > 0
      ? { paddingRight: `${publicDockPadding}px` }
      : undefined;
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
    <div ref={dialogContentRef} className={dialogContentClassName} style={dialogContentStyle}>
      {mainPanel}
    </div>
  );

  if (!isOpen) {
    return null;
  }

  const publishDialog = (
    <ChatPublishDialog
      isOpen={publishDialogOpen}
      agent={publishApiAgent}
      onClose={() => setPublishDialogOpen(false)}
    />
  );

  const appPickerDialog = (
    <AppPickerDialog
      isOpen={appPickerDialogOpen}
      onClose={() => setAppPickerDialogOpen(false)}
      onScreenshotCaptured={handleScreenshotCaptured}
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
                    Use `p1_chat` with action: &quot;send_message&quot; to start a fresh
                    conversation with attachments.
                  </li>
                  <li>
                    Add a `context` string when creating the chat to feed hidden instructions to the
                    provider (not shown to the end user).
                  </li>
                  <li>
                    To continue an existing session, pass the `sessionId` from the first response to
                    a subsequent `send_message` action.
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
                <DocsExamples
                  baseUrl={sessionDocsApiBaseUrl}
                  operationIds={chatDocOperationIds}
                  exampleIds={['executeTool:createChat', 'executeTool:followUpChat']}
                  exampleGroup="tools"
                />
              </section>
              <section className="space-y-2">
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

  const handleCloseSettingsDialog = useCallback(() => {
    setSettingsDialogOpen(false);

    // In windowed mode, shrink back to normal size
    if (windowed) {
      const api = (
        window as {
          avatarOverlayAPI?: { resizeWindow?: (w: number, h: number) => Promise<unknown> };
        }
      ).avatarOverlayAPI;
      if (api?.resizeWindow) {
        // Shrink back - use -1 for width to keep current, reset height
        const baseHeight = dockStreamsAvailable && !isVoiceMode ? 680 : 600;
        api.resizeWindow(-1, baseHeight);
      }
    }
  }, [windowed, dockStreamsAvailable, isVoiceMode]);

  const settingsDialog = (
    <ChatSessionSettingsDialog
      isOpen={settingsDialogOpen}
      onClose={handleCloseSettingsDialog}
      activeTab={settingsDialogTab}
      onTabChange={setSettingsDialogTab}
      sessionId={sessionId}
      exportJson={exportJson}
      onDownloadExport={handleDownloadExport}
      sessionConfigSummary={sessionConfigSummary}
      configSection={configSection}
      onConfigSectionChange={setConfigSection}
      toolSummary={toolSummary}
      sessionProfiles={sessionProfiles}
      autoApproveTools={autoApproveTools}
      onAutoApproveChange={handleAutoApproveChange}
      allowAgentViewUserActions={shareUserActionsWithAgent}
      onAgentViewUserActionsChange={setShareUserActionsWithAgent}
      showHiddenMessages={showHiddenMessages}
      onShowHiddenMessagesChange={setShowHiddenMessages}
      onCloseResources={canUseSessionActions ? handleCloseResources : undefined}
      closeResourcesLoading={closeResourcesLoading}
      chatTitle={sessionTitle}
      onSaveChatTitle={canUseSessionActions ? handleSaveChatTitle : undefined}
      renameSaving={renameSubmitting}
      onDeleteChat={
        canUseSessionActions
          ? () => {
              setSettingsDialogOpen(false);
              setDeleteDialogOpen(true);
            }
          : undefined
      }
      deleteDisabled={deleteSubmitting}
      onToolClick={toolId => {
        setToolPageToolId(toolId);
        setCurrentView('tools-builtin');
      }}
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
            onClick={() => {
              void handleSaveChatTitle(renameValue).then(() => setRenameDialogOpen(false));
            }}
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
          Delete <span className="font-semibold text-white">"{stripPastedTags(sessionTitle)}"</span>
          ? This removes the transcript, attachments, recordings, and live-stream assets associated
          with this session.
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

  const shouldShowApprovalDialog = Boolean(
    effectivePendingApproval &&
    !autoApproveTools &&
    dismissedApprovalId !== effectivePendingApprovalId &&
    (!isVoiceMode || showAvatarApprovalDialog) &&
    // Don't show in main app when overlay is active - overlay handles approvals
    !avatarOverlayActive
  );

  const approvalPreview = useMemo<{
    frameSrc: string | null;
    overlay: { xPercent: number; yPercent: number } | null;
    streamLabel: string | null;
    streamIcon: string | null;
    suppressed: boolean;
    terminalText: string | null;
    terminalTextRaw: string | null;
    streamId: string | null;
  } | null>(() => {
    const approvalSource = effectivePendingApproval;
    if (!approvalSource || !shouldShowApprovalDialog) {
      return null;
    }
    const args =
      approvalSource.tool?.arguments && typeof approvalSource.tool.arguments === 'object'
        ? (approvalSource.tool.arguments as Record<string, any>)
        : {};
    const normalizedToolId = normalizeToolIdentifier(
      approvalSource.tool?.resolvedId ?? approvalSource.tool?.name
    );
    if (!normalizedToolId) {
      return null;
    }
    const targetSessionId = approvalSource.sessionId ?? sessionIdForStreams;
    if (!targetSessionId) {
      return null;
    }

    // Use deriveStreamTargetHints to extract appId, windowId, etc. from tool arguments
    // This matches the logic used in TextChatTimeline for tool preview resolution
    const toolMeta = (approvalSource.tool as Record<string, any> | undefined)?.metadata;
    const hints = deriveStreamTargetHints(args, [
      toolMeta && typeof toolMeta === 'object' ? toolMeta : undefined,
    ]);

    // Try to find stream by explicit streamId first
    const pausedStreamId = toIdentifierString(approvalSource.streamId);
    const streamIdFromArgs =
      typeof (args.streamId ?? args.streamID) === 'string'
        ? ((args.streamId ?? args.streamID) as string)
        : undefined;
    const explicitStreamId = pausedStreamId || streamIdFromArgs || hints.streamId || null;

    let stream: LiveStream | null = null;

    // First try explicit streamId lookup
    if (explicitStreamId) {
      stream =
        getStreamFromStore(targetSessionId, explicitStreamId) ??
        liveStreams.find(entry => entry.streamId === explicitStreamId) ??
        null;
    }

    // If no stream found by explicit ID, use findStreamForToolPreview to match by appId/windowId
    if (!stream && liveStreams.length > 0) {
      stream = findStreamForToolPreview(normalizedToolId, liveStreams, hints);
    }

    const frame = stream ? getLatestVisualFrameEntry(stream) : null;
    const fallbackStreamLabel =
      approvalSource.appName || approvalSource.windowName
        ? deriveStreamTitle(approvalSource.appName ?? '', approvalSource.windowName ?? '')
        : null;
    const streamLabel =
      stream && frame ? getStreamTitle(stream) : frame ? fallbackStreamLabel : null;
    const streamIcon = stream?.appIcon ?? approvalSource.appIcon ?? null;
    const suppressed = shouldSuppressToolPreview(normalizedToolId);
    const terminalFrame = stream ? getLatestTerminalFrameEntry(stream) : null;
    // Terminal frames now use path-based content loading
    // For preview purposes, we pass the path and let the display component fetch content
    const terminalText = terminalFrame?.path ? terminalFrame.path : null;
    const terminalTextRaw = terminalFrame?.path ?? null;
    const resolvedStreamId = stream?.streamId ?? explicitStreamId ?? null;
    if (!stream || suppressed) {
      return {
        frameSrc: null,
        overlay: null,
        streamLabel,
        streamIcon,
        suppressed,
        terminalText: null,
        terminalTextRaw: null,
        streamId: resolvedStreamId,
      };
    }
    if (!frame) {
      return {
        frameSrc: null,
        overlay: null,
        streamLabel,
        streamIcon,
        suppressed,
        terminalText,
        terminalTextRaw,
        streamId: resolvedStreamId,
      };
    }
    // Don't use .ansi files as image sources - they're text files
    const isTerminalAsset = frame.path?.toLowerCase().endsWith('.ansi');
    const frameSrc = isTerminalAsset ? null : (resolveSessionAssetSrc([frame.path]) ?? frame.path);
    const overlay = isClickToolIdentifier(normalizedToolId)
      ? (computeClickOverlay(args, frame) ?? deriveOverlayFromAnnotations(stream, frame))
      : null;
    return {
      frameSrc,
      overlay,
      streamLabel,
      streamIcon,
      suppressed,
      terminalText,
      terminalTextRaw,
      streamId: resolvedStreamId,
    };
  }, [
    effectivePendingApproval,
    getStreamFromStore,
    liveStreams,
    sessionIdForStreams,
    shouldShowApprovalDialog,
  ]);

  // Extract tool reason from arguments
  const approvalToolReason = (() => {
    const args = effectivePendingApproval?.tool?.arguments;
    if (!args || typeof args !== 'object') return null;
    const reasonKeys = ['x_aglit_tool_reason', 'toolReason'];
    for (const key of reasonKeys) {
      const value = (args as Record<string, unknown>)[key];
      if (typeof value === 'string' && value.trim().length > 0) {
        return value.trim();
      }
    }
    return null;
  })();
  const formattedApprovalReason = formatToolReasonText(approvalToolReason);

  const approvalLoadingState = useMemo(() => {
    if (!pendingToolApproval) {
      return { isApproving: false, isRejecting: false };
    }
    const pendingId = pendingToolApproval.id;
    return {
      isApproving: approvingToolId === pendingId,
      isRejecting: rejectingToolId === pendingId,
    };
  }, [approvingToolId, pendingToolApproval, rejectingToolId]);

  const handleCloseApprovalDialog = useCallback(() => {
    if (effectivePendingApprovalId) {
      setDismissedApprovalId(effectivePendingApprovalId);
    }
    setStickyPendingApproval(null);
    setShowAvatarApprovalDialog(false);
  }, [effectivePendingApprovalId]);

  // Build mock execution for approval dialog
  const approvalMockExecution = useMemo<ToolExecutionRecord | null>(() => {
    if (!effectivePendingApproval) return null;
    const pendingTool = effectivePendingApproval.tool;
    const pendingArguments =
      pendingTool && pendingTool.arguments && typeof pendingTool.arguments === 'object'
        ? (pendingTool.arguments as Record<string, any>)
        : null;
    if (!pendingArguments) return null;
    const toolName =
      pendingTool?.name ?? pendingTool?.resolvedId ?? pendingTool?.displayName ?? 'pending_tool';
    return {
      id: effectivePendingApproval.id,
      toolName,
      displayName: pendingTool?.displayName ?? toolName,
      arguments: pendingArguments,
      result: null,
      isError: false,
      timestamp: effectivePendingApproval.createdAt,
      filePath: '',
      metadata: {
        resolvedToolId: pendingTool?.resolvedId ?? pendingTool?.name ?? pendingTool?.displayName,
      },
    };
  }, [effectivePendingApproval]);

  const approvalDialog =
    effectivePendingApproval && shouldShowApprovalDialog && approvalMockExecution ? (
      <ToolDetailDialog
        execution={approvalMockExecution}
        pendingApproval={effectivePendingApproval}
        onClose={handleCloseApprovalDialog}
        toolReason={formattedApprovalReason}
        streamPreview={
          approvalPreview && !approvalPreview.suppressed
            ? {
                frameSrc: approvalPreview.frameSrc,
                overlay: approvalPreview.overlay,
                streamLabel: approvalPreview.streamLabel,
                streamIcon: approvalPreview.streamIcon,
                streamId: approvalPreview.streamId,
              }
            : null
        }
        liveStreams={liveStreams}
        resolveStreamById={timelineStreamResolver ?? undefined}
        onApprove={() => {
          if (effectivePendingApproval) {
            // Capture the approval ID before closing
            const approvalId = effectivePendingApproval.id;
            const approvalData = effectivePendingApproval;
            const manualActionId =
              approvalData.type === 'manual'
                ? (approvalData.manualActions?.[0]?.id ?? undefined)
                : undefined;
            // Close dialog immediately to prevent race conditions when new approvals arrive
            handleCloseApprovalDialog();
            // Then process the approval
            void handleApproveTool(approvalId, {
              pendingApproval: approvalData,
              manualActionId,
            });
          }
        }}
        onReject={() => {
          if (effectivePendingApproval) {
            if (effectivePendingApproval.type === 'manual') {
              const manualActionId =
                effectivePendingApproval.manualActions?.[1]?.id ??
                effectivePendingApproval.manualActions?.[0]?.id ??
                undefined;
              handleCloseApprovalDialog();
              void handleApproveTool(effectivePendingApproval.id, {
                pendingApproval: effectivePendingApproval,
                manualActionId,
              });
              return;
            }
            setShowRejectReasonDialog(true);
          }
        }}
        isApproving={approvalLoadingState.isApproving}
        isRejecting={approvalLoadingState.isRejecting}
        isAgentModeEnabled={autoApproveTools}
        onToggleAgentMode={() => {
          void handleAutoApproveChange(!autoApproveTools);
        }}
        resolveAssetUrl={path => resolveSessionAssetSrc([path]) ?? path}
      />
    ) : null;

  // Approval reminder removed - now displayed inline in the TextChatTimeline as pending approval banner
  const approvalDialogReminder = null;

  const handleCloseAssistantReasoning = useCallback(() => {
    setIsAssistantReasoningOpen(false);
    setAssistantReasoningMessages(null);
    setAssistantReasoningTargetKey(null);
  }, []);

  const assistantReasoningDialog =
    isAssistantReasoningOpen && assistantReasoningMessages ? (
      <AssistantReasoningDialog
        isOpen={true}
        onClose={handleCloseAssistantReasoning}
        messages={assistantReasoningMessages}
        formatTimestamp={formatTimestamp}
        liveStreams={liveStreams}
        resolveStreamById={timelineStreamResolver ?? undefined}
        onStreamPreviewClick={handleReasoningStreamPreview}
        compact={windowed}
        scrollRef={assistantReasoningScrollRef}
      />
    ) : null;

  const rejectReasonDialog =
    showRejectReasonDialog && effectivePendingApproval ? (
      <Dialog
        isOpen
        onClose={() => {
          setShowRejectReasonDialog(false);
          setRejectReason('');
        }}
        title="Reject Tool"
        maxWidth="md"
        zIndex={100002}
      >
        <div className="space-y-4 text-sm text-blue-50/90">
          <p className="text-slate-300">
            Provide an optional reason for rejecting this tool. The reason will be shown to the
            assistant so it can understand why and adjust its approach.
          </p>
          <textarea
            className="w-full rounded-lg border border-slate-600/60 bg-slate-800/60 px-3 py-2 text-sm text-slate-100 placeholder-slate-400 focus:border-slate-500 focus:outline-none focus:ring-1 focus:ring-slate-500"
            rows={3}
            placeholder="e.g., I don't want to modify that file, try a different approach..."
            value={rejectReason}
            onChange={e => setRejectReason(e.target.value)}
            autoFocus
          />
          <div className="flex justify-end gap-3 pt-2">
            <button
              type="button"
              className="rounded-lg border border-slate-600/60 px-4 py-2 text-sm text-slate-200 hover:bg-slate-800/60"
              onClick={() => {
                setShowRejectReasonDialog(false);
                setRejectReason('');
              }}
              disabled={approvalLoadingState.isRejecting}
            >
              Cancel
            </button>
            <button
              type="button"
              className="rounded-lg border border-red-500/50 bg-red-500/20 px-4 py-2 text-sm font-semibold text-red-100 hover:bg-red-500/30"
              onClick={async () => {
                if (approvalLoadingState.isRejecting) {
                  return;
                }
                // Pass effectivePendingApproval as third arg so rejection works even after app restart
                // when pendingToolApproval in controller state might be null but stickyPendingApproval is set
                const didReject = await handleRejectTool(
                  effectivePendingApproval.id,
                  rejectReason,
                  effectivePendingApproval
                );
                if (didReject) {
                  setShowRejectReasonDialog(false);
                  setRejectReason('');
                  // Also close the approval dialog by clearing sticky state
                  setStickyPendingApproval(null);
                }
              }}
              disabled={
                approvalLoadingState.isApproving ||
                approvalLoadingState.isRejecting ||
                !effectivePendingApproval
              }
            >
              {approvalLoadingState.isRejecting ? 'Rejecting…' : 'Reject Tool'}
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
            className="pointer-events-none fixed right-0 bottom-0 z-[100000] flex"
            style={{ top: isLandscapeLayout ? 0 : `${publicDockTop}px` }}
          >
            <div
              className="pointer-events-auto flex pl-3"
              style={publicDockWidthPx ? { width: `${publicDockWidthPx}px` } : undefined}
            >
              <LiveStreamDock
                streams={dockStreams}
                placement="side"
                onOpenStream={handleOpenLiveStream}
                onMinimizeStream={handleMinimizeStream}
                onCloseStream={handleCloseStream}
                className="flex w-full"
                stickyClassName="top-0 max-h-full overflow-y-auto pr-0"
                forceVisible
                hideUserActionsFromAgent={hideUserActionsFromAgent}
                compact={isLandscapeLayout}
              />
            </div>
          </div>
        ) : null}
        {publishDialog}
        {appPickerDialog}
        {docsDialog}
        {settingsDialog}
        {renameDialog}
        {deleteDialog}
        {approvalDialog}
        {approvalDialogReminder}
        {assistantReasoningDialog}
        {/* Tool execution dialog from todo Done pill */}
        {todoSelectedExecution && (
          <ToolDetailDialog
            execution={todoSelectedExecution}
            onClose={() => {
              setTodoSelectedExecution(null);
              setIsToolDialogOpen(false);
            }}
            liveStreams={liveStreams}
            resolveStreamById={timelineStreamResolver ?? undefined}
            resolveAssetUrl={path => resolveSessionAssetSrc([path]) ?? path}
          />
        )}
        {rejectReasonDialog}
        {activeStreamEntry && !isToolDialogOpen ? (
          <Dialog
            isOpen={true}
            onClose={handleCloseLiveStream}
            maxWidth="6xl"
            showCloseButton
            headerContent={null}
            zIndex={100003}
            variant="default"
            contentClassName="p-0 overflow-hidden"
            overlayPaddingClassName="px-4 sm:px-8 py-8"
          >
            <LiveStreamWindow
              event={activeStreamEntry}
              variant="full"
              showControls={true}
              onClose={() => activeStreamId && handleCloseStream(activeStreamId)}
              onMinimize={() => activeStreamId && handleMinimizeStream(activeStreamId)}
              onExpand={handleCloseLiveStream}
              browserProfileId={sessionProfiles.browserProfileId}
              hideUserActionsFromAgent={hideUserActionsFromAgent}
              startFrame={expandedStreamStartFrame ?? undefined}
            />
          </Dialog>
        ) : null}
      </>
    );
  }

  // Windowed mode - compact floating window with simplified header
  // Used by the Electron overlay window (chat or speak mode)
  if (windowed) {
    return (
      <div
        className="w-full h-full flex flex-col overflow-hidden"
        style={{
          background:
            'linear-gradient(135deg, rgba(15, 23, 42, 0.98) 0%, rgba(30, 41, 59, 0.98) 100%)',
          borderRadius: '16px',
          border: '1px solid rgba(148, 163, 184, 0.2)',
          boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.5)',
        }}
      >
        {/* Compact Header / Drag Region - taller for easier dragging */}
        <div
          className="drag-region flex items-center justify-between px-3 py-2.5 border-b border-slate-700/50 cursor-grab active:cursor-grabbing"
          style={{ minHeight: '40px', WebkitAppRegion: 'drag' } as React.CSSProperties}
        >
          <div className="flex items-center gap-2 min-w-0">
            <GripVertical size={16} className="text-slate-400 shrink-0" />
            <span className="text-xs font-medium text-slate-300 truncate">{resolvedAgentName}</span>
          </div>
          <div
            className="no-drag flex items-center gap-1 shrink-0"
            style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
          >
            {/* Mic toggle button with device selector dropdown - only in avatar/voice mode */}
            {isVoiceMode && (
              <div className="relative">
                {(() => {
                  const selectedDeviceLabel = audioDevices.find(
                    d => d.deviceId === selectedAudioDeviceId
                  )?.label;
                  const micStatus = isMicMuted
                    ? 'Unmute microphone'
                    : recordingState === 'recording'
                      ? 'Mute microphone'
                      : recordingState === 'connecting'
                        ? 'Connecting...'
                        : 'Unmute microphone';
                  const tooltip = selectedDeviceLabel
                    ? `${micStatus}\n🎤 ${selectedDeviceLabel}`
                    : micStatus;
                  // Audio-reactive styling
                  const isRecording = recordingState === 'recording' && !isMicMuted;
                  const audioIntensity = Math.min(1, micAudioLevel * 3); // Amplify for visibility
                  const glowOpacity = isRecording ? 0.2 + audioIntensity * 0.4 : 0;
                  const iconScale = isRecording ? 1 + audioIntensity * 0.2 : 1;
                  // Use MicOff icon and red styling when muted
                  const MicIcon = isMicMuted ? MicOff : Mic;
                  return (
                    <button
                      ref={headerMicButtonRef}
                      onClick={handleHeaderMicToggle}
                      className={`p-1.5 rounded-lg transition-colors flex items-center gap-0.5 ${
                        isMicMuted
                          ? 'bg-red-500/20 text-red-400 hover:bg-red-500/30'
                          : recordingState === 'recording'
                            ? 'text-green-400 hover:bg-green-500/30'
                            : recordingState === 'connecting'
                              ? 'bg-yellow-500/20 text-yellow-400 animate-pulse'
                              : 'bg-slate-700/50 text-slate-400 hover:bg-green-500/20 hover:text-green-400'
                      }`}
                      style={{
                        backgroundColor: isMicMuted
                          ? 'rgba(239, 68, 68, 0.2)' // red-500 with opacity
                          : isRecording
                            ? `rgba(34, 197, 94, ${glowOpacity})`
                            : undefined,
                        boxShadow:
                          isRecording && audioIntensity > 0.1
                            ? `0 0 ${8 + audioIntensity * 12}px rgba(34, 197, 94, ${audioIntensity * 0.6})`
                            : undefined,
                      }}
                      title={tooltip}
                    >
                      <MicIcon
                        size={14}
                        style={{ transform: `scale(${iconScale})`, transition: 'transform 50ms' }}
                      />
                      {/* Dropdown arrow for device selection - always visible */}
                      <ChevronDown
                        size={10}
                        className="text-slate-500 hover:text-slate-300 cursor-pointer"
                        onClick={e => {
                          e.stopPropagation();
                          loadAudioDevices();
                          setShowAudioDeviceMenu(prev => !prev);
                        }}
                      />
                    </button>
                  );
                })()}
                {/* Device selection menu */}
                {showAudioDeviceMenu && (
                  <div
                    ref={audioDeviceMenuRef}
                    className="absolute top-full right-0 mt-1 w-56 bg-slate-800 border border-slate-600 rounded-lg shadow-xl z-50 py-1 max-h-48 overflow-y-auto"
                  >
                    <div className="px-3 py-1.5 text-xs font-medium text-slate-400 border-b border-slate-700">
                      Select Microphone
                    </div>
                    {audioDevices.length === 0 ? (
                      <div className="px-3 py-2 text-sm text-slate-500">No devices found</div>
                    ) : (
                      audioDevices.map(device => {
                        const isSelected = device.deviceId === selectedAudioDeviceId;
                        const isVirtual = /virtual|sync|loopback|blackhole|aggregate/i.test(
                          device.label
                        );
                        return (
                          <button
                            key={device.deviceId}
                            onClick={() => handleAudioDeviceSelect(device.deviceId)}
                            className={`w-full px-3 py-2 text-left text-sm transition-colors flex items-center gap-2 ${
                              isSelected
                                ? 'bg-green-500/20 text-green-300'
                                : 'text-slate-300 hover:bg-slate-700'
                            }`}
                          >
                            <span
                              className={`w-2 h-2 rounded-full ${isSelected ? 'bg-green-400' : 'bg-transparent'}`}
                            />
                            <span className="truncate flex-1">{device.label}</span>
                            {isVirtual && (
                              <span className="text-xs text-amber-400/70 shrink-0">virtual</span>
                            )}
                          </button>
                        );
                      })
                    )}
                  </div>
                )}
              </div>
            )}
            {/* Expand to main window - transfers session to main app */}
            <button
              onClick={() => {
                // In windowed mode, we use the avatarOverlayAPI from the overlay preload
                const avatarOverlayAPI = (
                  window as unknown as {
                    avatarOverlayAPI?: { toggleFullscreen?: () => Promise<boolean> };
                  }
                ).avatarOverlayAPI;
                if (avatarOverlayAPI?.toggleFullscreen) {
                  void avatarOverlayAPI.toggleFullscreen();
                }
              }}
              className="p-1.5 rounded-lg bg-slate-700/50 text-slate-400 hover:bg-sky-500/20 hover:text-sky-400 transition-colors"
              title="Expand to main window"
            >
              <Maximize2 size={14} />
            </button>
            <button
              onClick={() => {
                // Close the overlay window completely
                const avatarOverlayAPI = (
                  window as unknown as {
                    avatarOverlayAPI?: { exit?: () => void };
                  }
                ).avatarOverlayAPI;
                if (avatarOverlayAPI?.exit) {
                  avatarOverlayAPI.exit();
                } else {
                  resetAndClose();
                }
              }}
              className="p-1.5 rounded-lg bg-slate-700/50 text-slate-400 hover:bg-red-500/20 hover:text-red-400 transition-colors"
              title="Close window"
            >
              <X size={14} />
            </button>
          </div>
        </div>

        {/* Main Content - uses existing mainPanel with hideHeader */}
        <div className="flex-1 flex flex-col min-h-0 overflow-hidden">{mainPanel}</div>

        {/* Dialogs */}
        {publishDialog}
        {appPickerDialog}
        {settingsDialog}
        {renameDialog}
        {deleteDialog}
        {approvalDialog}
        {approvalDialogReminder}
        {assistantReasoningDialog}
        {rejectReasonDialog}

        {/* Fixed drag strip at top - stays above dialogs for window dragging */}
        {ReactDOM.createPortal(
          <div
            className="fixed top-0 left-0 right-0 h-3 cursor-grab active:cursor-grabbing"
            style={
              {
                zIndex: 100010, // Higher than Dialog z-index (100002)
                WebkitAppRegion: 'drag',
                background: 'transparent',
              } as React.CSSProperties
            }
          />,
          document.body
        )}
      </div>
    );
  }

  // When avatar overlay is active, hide the main dialog but keep session management running
  // The overlay window handles all UI, this component just manages the session
  return (
    <>
      {!avatarOverlayActive && (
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
      )}

      {showDesktopFloatingDock && !isToolDialogOpen && !avatarOverlayActive
        ? ReactDOM.createPortal(
            <div
              className="pointer-events-none fixed right-12 sm:right-16 bottom-12 z-[100000] hidden lg:flex"
              style={{ top: '36px' }}
            >
              <div className="pointer-events-auto flex">
                <LiveStreamDock
                  streams={dockStreams}
                  placement="side"
                  onOpenStream={handleOpenLiveStream}
                  onMinimizeStream={handleMinimizeStream}
                  onCloseStream={handleCloseStream}
                  className="flex w-[384px]"
                  stickyClassName="top-0 max-h-full overflow-y-auto pr-0"
                  forceVisible
                  hideUserActionsFromAgent={hideUserActionsFromAgent}
                />
              </div>
            </div>,
            document.body
          )
        : null}

      {publishDialog}
      {appPickerDialog}
      {docsDialog}
      {settingsDialog}
      {renameDialog}
      {deleteDialog}
      {/* Hide approval dialog when overlay is active - overlay handles approvals via VoiceChatContainer */}
      {!avatarOverlayActive && approvalDialog}
      {!avatarOverlayActive && approvalDialogReminder}
      {assistantReasoningDialog}
      {/* Tool execution dialog from todo Done pill */}
      {todoSelectedExecution && (
        <ToolDetailDialog
          execution={todoSelectedExecution}
          onClose={() => {
            setTodoSelectedExecution(null);
            setIsToolDialogOpen(false);
          }}
          liveStreams={liveStreams}
          resolveStreamById={timelineStreamResolver ?? undefined}
          resolveAssetUrl={path => resolveSessionAssetSrc([path]) ?? path}
        />
      )}
      {!avatarOverlayActive && rejectReasonDialog}
      {activeStreamEntry && !isToolDialogOpen ? (
        <Dialog
          isOpen={true}
          onClose={handleCloseLiveStream}
          maxWidth="6xl"
          showCloseButton
          headerContent={null}
          zIndex={100003}
          variant="default"
          contentClassName="p-0 overflow-hidden"
          overlayPaddingClassName="px-4 sm:px-8 py-8"
        >
          <LiveStreamWindow
            event={activeStreamEntry}
            variant="full"
            showControls={true}
            onClose={() => activeStreamId && handleCloseStream(activeStreamId)}
            onMinimize={() => activeStreamId && handleMinimizeStream(activeStreamId)}
            onExpand={handleCloseLiveStream}
            browserProfileId={sessionProfiles.browserProfileId}
            hideUserActionsFromAgent={hideUserActionsFromAgent}
            startFrame={expandedStreamStartFrame ?? undefined}
          />
        </Dialog>
      ) : null}
    </>
  );
});

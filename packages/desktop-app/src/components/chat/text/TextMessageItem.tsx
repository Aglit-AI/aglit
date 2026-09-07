/* eslint-disable max-lines */
import { SESSION_ASSET_SCHEME, resolveSessionAssetSrc } from '@/components/shared/SecureMedia';

import React, {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import type {
  SessionConversation,
  SessionMessageAttachment,
  SessionPausedAction,
  SubsessionSummary,
  ToolExecutionRecord,
} from '@aglit-ai/types';
import {
  Bot,
  Box,
  CheckCircle2,
  FileText,
  ImageIcon,
  MessageCircle,
  Music,
  Paperclip,
  Play,
  User,
  Video,
} from 'lucide-react';

import { useToolPresentationStore } from '../../../stores/toolPresentationStore';
import { openExternalUrl } from '../../../utils/externalLinks';
import MarkdownRenderer, {
  getSessionMediaIdentitiesFromMarkdown,
  getSessionMediaIdentity,
} from '../../MarkdownRenderer';
import { ExpandableSecureImage, ExpandableSecureVideo } from '../../shared/ExpandableSecureMedia';
import { SecureAudio, SecureImage } from '../../shared/SecureMedia';
import {
  FormattedToolRequestAndResponse,
  hasFormattedView,
} from '../FormattedToolRequestAndResponse';
import { stripPastedTags } from '../PastedContentInput';
import { ToolExecutionPill, isToolExecutionHiddenFromPill } from '../shared/ToolExecutionPill';
import { ToolIcon } from '../shared/ToolIcon';
import { resolveCoreToolPillGlyph } from '../shared/ToolPillGlyph';
import {
  buildToolPillExecutions,
  filterExecuteToolsChildExecutions,
  isSystemExecuteToolsTool,
} from '../shared/executeToolsModel';
import { isToolExecutionPendingOrExecuting } from '../shared/toolExecutionStatus';
import { TimelineToolPreviewProvider } from '../tool-previews/TimelineToolPreviewContext';
import { normalizeToolIdentifier, resolveToolExecutionKey } from '../toolIdentifiers';
import { WaitPreviewBadge, isWaitPreviewExecution } from './WaitPreviewBadge';
import { resolveAssistantCardTimestamp } from './assistantCardTimestamp';
import {
  collectAssistantMessageAttachments,
  resolveCompletedTodoProofItemsFromMetadata,
} from './completedTodoProofItems';
import { getMessageAuthor } from './messageAuthor';
import {
  decodeCodexMarkersForPlainText,
  hasMarkdown,
  stripCodexBoldWrapper,
} from './textMessageFormatting';

const toTimestampValue = (value: Date | string | number | undefined): number | null => {
  if (!value) return null;
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string') {
    const parsed = new Date(value);
    const ms = parsed.getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  return null;
};

const TOOL_PREVIEW_MIN_VISIBLE_MS = 3000;
const COMPACT_TOOL_PREVIEW_HEIGHT_CLASS = 'max-h-[160px]';

const FILE_VIEW_TOOL_IDS = new Set(['p1_file_view', 'p1_file_read']);

const getRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

const RESPONSE_ONLY_SYSTEM_ACTIONS = new Set([
  'reply_to_user',
  'respond_to_user',
  'request_clarification',
]);

const isResponseOnlySystemExecution = (
  execution: ToolExecutionRecord | null | undefined
): boolean => {
  if (!execution) {
    return false;
  }
  const metadata = getRecord(execution.metadata);
  const normalizedToolId = normalizeToolIdentifier(
    execution.toolId ||
      execution.toolName ||
      (typeof metadata?.resolvedToolId === 'string' ? metadata.resolvedToolId : '')
  );
  if (normalizedToolId !== 'p1_system' && !normalizedToolId.startsWith('p1_system_')) {
    return false;
  }
  const args = getRecord(execution.arguments);
  const directAction =
    typeof args?.action === 'string'
      ? args.action.trim().toLowerCase()
      : typeof metadata?.action === 'string'
        ? metadata.action.trim().toLowerCase()
        : '';
  const action = directAction || normalizedToolId.slice('p1_system_'.length);
  return RESPONSE_ONLY_SYSTEM_ACTIONS.has(action);
};

const reconcileAdvancedToolStatuses = (executions: ToolExecutionRecord[]): ToolExecutionRecord[] =>
  executions.map((execution, index) => {
    const hasLaterExecution = index < executions.length - 1;
    if (
      !hasLaterExecution ||
      execution.approvalStatus === 'pending' ||
      !isToolExecutionPendingOrExecuting(execution)
    ) {
      return execution;
    }

    const metadata = getRecord(execution.metadata);
    return {
      ...execution,
      ...(execution.toolExecutionContext
        ? {
            toolExecutionContext: {
              ...execution.toolExecutionContext,
              status: 'completed',
            },
          }
        : {}),
      metadata: {
        ...(metadata ?? {}),
        isExecuting: false,
        status: 'completed',
      },
    };
  });

const extractToolPreviewOutput = (
  execution: ToolExecutionRecord
): Record<string, unknown> | null => {
  const directMeta = getRecord((execution as Record<string, unknown>)._meta);
  const directMetaResult = getRecord(directMeta?.result);
  if (directMetaResult) {
    return directMetaResult;
  }
  if (directMeta && Object.keys(directMeta).length > 0) {
    return directMeta;
  }

  const result = getRecord(execution.result);
  const resultMeta = getRecord(result?._meta);
  const resultMetaResult = getRecord(resultMeta?.result);
  if (resultMetaResult) {
    return resultMetaResult;
  }
  if (resultMeta) {
    return resultMeta;
  }
  return result;
};

const extractPreviewText = (value: unknown): string | null => {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  if (!Array.isArray(value)) {
    return null;
  }
  const text = value
    .map(item => {
      const record = getRecord(item);
      const itemText = record?.text;
      return typeof itemText === 'string' && itemText.trim().length > 0 ? itemText : null;
    })
    .filter((item): item is string => Boolean(item))
    .join('\n');
  return text.trim().length > 0 ? text : null;
};

const hasPreviewableFilePath = (filePath: unknown, mimeType: unknown): boolean => {
  const lowerPath = typeof filePath === 'string' ? filePath.toLowerCase() : '';
  const lowerMime = typeof mimeType === 'string' ? mimeType.toLowerCase() : '';
  return (
    /\.(avif|bmp|gif|heic|heif|jpe?g|png|svg|tiff?|webp|mp4|webm|mov|avi|mkv|m4v|mp3|wav|m4a|aac|ogg|oga|opus|flac|weba|aif|aiff|amr|wma|caf|alac|pdf|glb|gltf|stl|fbx|md|mdx|txt|log|json|ya?ml|xml|csv|ts|tsx|js|jsx|py|java|go|rs|swift|c|cc|cpp|h|hpp|sh|bash|zsh|ps1|rb|php|html?|css|scss|sass|sql|toml|ini|conf|env)$/i.test(
      lowerPath
    ) ||
    lowerMime.startsWith('image/') ||
    lowerMime.startsWith('video/') ||
    lowerMime.startsWith('audio/') ||
    lowerMime.startsWith('text/') ||
    lowerMime.includes('pdf') ||
    lowerMime.includes('json') ||
    lowerMime.includes('xml') ||
    lowerMime.includes('gltf') ||
    lowerMime.includes('stl') ||
    lowerMime.includes('fbx') ||
    lowerMime.includes('markdown')
  );
};

const isPersistentFilePreviewExecution = (execution: ToolExecutionRecord): boolean => {
  const metadata = getRecord(execution.metadata);
  const normalizedToolId = normalizeToolIdentifier(
    typeof metadata?.resolvedToolId === 'string' && metadata.resolvedToolId.trim().length > 0
      ? metadata.resolvedToolId
      : execution.toolName
  );
  const args = getRecord(execution.arguments) ?? {};
  const rawAction = typeof args.action === 'string' ? args.action.trim().toLowerCase() : null;
  const fileAction = rawAction === 'read' ? 'view' : rawAction;
  return (
    FILE_VIEW_TOOL_IDS.has(normalizedToolId) ||
    (normalizedToolId === 'p1_file' &&
      ['view', 'search', 'search_paths', 'search_content'].includes(fileAction ?? ''))
  );
};

const hasMeaningfulInlineFormattedPreview = (execution: ToolExecutionRecord): boolean => {
  if (!hasFormattedView(execution)) {
    return false;
  }
  if (!isPersistentFilePreviewExecution(execution)) {
    return true;
  }

  const args = getRecord(execution.arguments) ?? {};
  const output = extractToolPreviewOutput(execution);
  const outputMeta = getRecord(output?._meta);
  const filePath = output?.filePath ?? outputMeta?.filePath ?? args.file_path ?? args.path;
  const mimeType = output?.mimeType ?? outputMeta?.mimeType;
  const content =
    extractPreviewText(output?.content) ??
    extractPreviewText(output?.contentItems) ??
    extractPreviewText(getRecord(execution.result)?.content);
  const hasError =
    execution.isError === true || output?.success === false || output?.isError === true;
  const hasSearchQuery = [args.pattern, args.query, args.file_pattern, args.glob].some(
    value => typeof value === 'string' && value.trim().length > 0
  );

  return (
    hasError ||
    hasPreviewableFilePath(filePath, mimeType) ||
    Boolean(content) ||
    (typeof filePath === 'string' && filePath.trim().length > 0) ||
    hasSearchQuery
  );
};

const buildAssistantMessageKey = (message: AssistantChainMessage): string => {
  const timestamp = toTimestampValue(message.timestamp) ?? 0;
  const explicitId =
    typeof (message as { id?: string }).id === 'string' ? (message as { id?: string }).id! : '';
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

const isSameAssistantMessage = (
  candidate: AssistantChainMessage | null,
  latest: SessionConversation['messages'][number] | null
): boolean => {
  if (!candidate || !latest) return false;
  if (candidate === latest) return true;
  if (getMessageAuthor(candidate)?.id !== getMessageAuthor(latest)?.id) return false;
  const candidateId = candidate.toolUseId || candidate.id;
  const latestId = latest.toolUseId || latest.id;
  if (candidateId && latestId) return candidateId === latestId;
  const candidateTs = toTimestampValue(candidate.timestamp);
  const latestTs = toTimestampValue(latest.timestamp);
  if (candidateTs !== null && latestTs !== null) return candidateTs === latestTs;
  if (typeof candidate.content === 'string' && typeof latest.content === 'string') {
    return candidate.content === latest.content;
  }
  return false;
};

const resolveMessageContentText = (content: unknown, depth = 0): string => {
  if (depth > 4 || content == null) {
    return '';
  }
  if (typeof content === 'string') {
    return content;
  }
  if (Array.isArray(content)) {
    return content
      .map(item => resolveMessageContentText(item, depth + 1))
      .filter(Boolean)
      .join('\n');
  }
  if (typeof content === 'object') {
    const record = content as Record<string, unknown>;
    const directText =
      typeof record.text === 'string'
        ? record.text
        : typeof record.value === 'string'
          ? record.value
          : typeof record.output_text === 'string'
            ? record.output_text
            : typeof record.outputText === 'string'
              ? record.outputText
              : '';
    if (directText) {
      return directText;
    }
    const nestedContent = resolveMessageContentText(record.content, depth + 1);
    if (nestedContent) {
      return nestedContent;
    }
    return resolveMessageContentText(record.parts, depth + 1);
  }
  return '';
};

const resolveSubtaskIconPresentation = (subtask: SubsessionSummary) => {
  const appIcon = subtask.toolPresentation?.appIcon ?? null;
  const resolvedToolId = subtask.toolPresentation?.resolvedToolId ?? 'p1_chat';
  return {
    icon: appIcon,
    glyph: appIcon
      ? null
      : resolveCoreToolPillGlyph(resolvedToolId, 'h-3 w-3 shrink-0 text-sky-100'),
  };
};

const isDedicatedTerminalPreviewExecution = (tool: ToolExecutionRecord): boolean => {
  const metadata = getRecord(tool.metadata);
  const normalizedToolId = normalizeToolIdentifier(
    tool.toolId ||
      tool.toolName ||
      (typeof metadata?.resolvedToolId === 'string' ? metadata.resolvedToolId : '')
  );
  return normalizedToolId === 'p1_terminal' || normalizedToolId.startsWith('p1_terminal_');
};

const ASSISTANT_CARD_SESSION_TOOL_PREVIEW_LOOKBACK_MS = 10 * 60 * 1000;
const ASSISTANT_CARD_SESSION_TOOL_PREVIEW_LOOKAHEAD_MS = 2 * 60 * 1000;

const resolveToolExecutionTimestamp = (tool: ToolExecutionRecord): number | null => {
  const metadata =
    tool.metadata && typeof tool.metadata === 'object'
      ? (tool.metadata as Record<string, unknown>)
      : null;
  return (
    toTimestampValue(tool.timestamp as Date | string | number | undefined) ??
    toTimestampValue(tool.startedAt as Date | string | number | undefined) ??
    toTimestampValue(metadata?.startedAt as Date | string | number | undefined) ??
    toTimestampValue(metadata?.startTime as Date | string | number | undefined) ??
    toTimestampValue(metadata?.requestedAt as Date | string | number | undefined) ??
    toTimestampValue(metadata?.createdAt as Date | string | number | undefined)
  );
};

const resolveSessionLevelAssistantPreviewTool = (
  message: AssistantChainMessage,
  session: SessionConversation
): ToolExecutionRecord | null => {
  const messageTimestamp = toTimestampValue(message.timestamp);
  if (messageTimestamp === null) {
    return null;
  }

  let bestTool: ToolExecutionRecord | null = null;
  let bestDelta = Number.POSITIVE_INFINITY;
  for (const tool of session.toolExecutions ?? []) {
    if (
      !tool ||
      !hasFormattedView(tool) ||
      (isToolExecutionHiddenFromPill(tool) && !isDedicatedTerminalPreviewExecution(tool))
    ) {
      continue;
    }
    const toolTimestamp = resolveToolExecutionTimestamp(tool);
    if (toolTimestamp === null) {
      continue;
    }
    const delta = toolTimestamp - messageTimestamp;
    if (
      delta < -ASSISTANT_CARD_SESSION_TOOL_PREVIEW_LOOKBACK_MS ||
      delta > ASSISTANT_CARD_SESSION_TOOL_PREVIEW_LOOKAHEAD_MS
    ) {
      continue;
    }
    const distance = Math.abs(delta);
    if (distance < bestDelta) {
      bestDelta = distance;
      bestTool = tool;
    }
  }
  return bestTool;
};

const formatAttachmentUrl = (
  session: SessionConversation,
  attachment: SessionMessageAttachment
): string | undefined => {
  const rawUrl =
    typeof attachment.url === 'string' && attachment.url.trim().length > 0
      ? attachment.url.trim()
      : undefined;
  if (rawUrl && /^(?:https?:|data:|blob:)/i.test(rawUrl)) {
    return rawUrl;
  }
  if (attachment.localUri) return attachment.localUri;
  const rawRelative =
    typeof attachment.relativePath === 'string' && attachment.relativePath.trim().length > 0
      ? attachment.relativePath.trim()
      : rawUrl;
  const isAbsoluteHostPath =
    typeof rawRelative === 'string' &&
    (/^\//.test(rawRelative) || /^[a-zA-Z]:[\\/]/.test(rawRelative));
  const hostFileUri = isAbsoluteHostPath
    ? `/session-assets/sessions/${encodeURIComponent(session.id)}/host-file?path=${encodeURIComponent(
        rawRelative
      )}`
    : undefined;
  const relative =
    rawRelative && !isAbsoluteHostPath
      ? rawRelative.replace(/^\.\/+/, '').replace(/^\/+/, '')
      : undefined;
  const sessionScopedUri =
    relative && relative.length > 0
      ? `${SESSION_ASSET_SCHEME}sessions/${session.id}/${relative}`
      : undefined;
  const candidates = [
    attachment.sessionAssetUri,
    rawUrl,
    hostFileUri,
    sessionScopedUri,
    relative?.startsWith('/') ? relative : undefined,
  ];
  return resolveSessionAssetSrc(candidates);
};

const formatAttachmentPreviewUrl = (
  session: SessionConversation,
  attachment: SessionMessageAttachment
): string | undefined => {
  if (typeof attachment.previewUrl === 'string' && attachment.previewUrl.trim().length > 0) {
    return attachment.previewUrl.trim();
  }
  const previewAttachment: SessionMessageAttachment = {
    name: attachment.name,
    mimeType: attachment.mimeType,
    sessionAssetUri: attachment.previewSessionAssetUri,
    relativePath: attachment.previewRelativePath ?? attachment.previewPath,
  };
  return formatAttachmentUrl(session, previewAttachment);
};

const formatAttachmentSize = (bytes?: number): string | null => {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes)) return null;
  if (bytes <= 0) return '0 B';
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

const IMAGE_ATTACHMENT_EXTENSIONS = new Set([
  'png',
  'jpg',
  'jpeg',
  'gif',
  'webp',
  'bmp',
  'svg',
  'avif',
  'heic',
  'heif',
  'tif',
  'tiff',
]);
const AUDIO_ATTACHMENT_EXTENSIONS = new Set(['mp3', 'wav', 'm4a', 'aac', 'ogg', 'oga', 'flac']);
const VIDEO_ATTACHMENT_EXTENSIONS = new Set(['mp4', 'webm', 'mov', 'm4v', 'avi', 'mkv']);
const HTML_ATTACHMENT_EXTENSIONS = new Set(['html', 'htm', 'xhtml']);
const MODEL_3D_ATTACHMENT_EXTENSIONS = new Set(['glb', 'gltf', 'stl', 'fbx']);

const looksLikeOpaqueAttachmentName = (value: string): boolean => {
  const trimmed = value.trim();
  if (!trimmed) {
    return true;
  }
  const basename = trimmed.split(/[\\/]/).pop() ?? trimmed;
  const withoutExtension = basename.replace(/\.[a-z0-9]+$/i, '');
  return (
    /^[0-9a-f]{32,}$/i.test(withoutExtension) ||
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      withoutExtension
    )
  );
};

const getAttachmentBasename = (value?: string | null): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }
  const normalized = trimmed.split('?')[0]?.split('#')[0] ?? trimmed;
  const basename = normalized.split(/[\\/]/).pop()?.trim() ?? '';
  return basename || null;
};

const getAttachmentExtension = (attachment: SessionMessageAttachment): string => {
  const basename =
    getAttachmentBasename(attachment.name) ??
    getAttachmentBasename(attachment.url) ??
    getAttachmentBasename(attachment.relativePath) ??
    getAttachmentBasename(attachment.localUri) ??
    getAttachmentBasename(attachment.sessionAssetUri);
  return basename?.split('.').pop()?.toLowerCase() ?? '';
};

const resolveAttachmentRenderKind = (
  attachment: SessionMessageAttachment
): NonNullable<SessionMessageAttachment['renderAs']> => {
  if (attachment.renderAs) {
    return attachment.renderAs;
  }
  const mimeType = attachment.mimeType?.toLowerCase() ?? '';
  if (mimeType.startsWith('image/')) return 'image';
  if (mimeType.startsWith('audio/')) return 'audio';
  if (mimeType.startsWith('video/')) return 'video';
  if (mimeType.includes('html')) return 'html';
  if (mimeType.includes('gltf') || mimeType.includes('stl') || mimeType.includes('fbx')) {
    return 'model3d';
  }
  const extension = getAttachmentExtension(attachment);
  if (IMAGE_ATTACHMENT_EXTENSIONS.has(extension)) return 'image';
  if (AUDIO_ATTACHMENT_EXTENSIONS.has(extension)) return 'audio';
  if (VIDEO_ATTACHMENT_EXTENSIONS.has(extension)) return 'video';
  if (HTML_ATTACHMENT_EXTENSIONS.has(extension)) return 'html';
  if (MODEL_3D_ATTACHMENT_EXTENSIONS.has(extension)) return 'model3d';
  return 'file';
};

const isImageAttachment = (attachment: SessionMessageAttachment): boolean => {
  return resolveAttachmentRenderKind(attachment) === 'image';
};

const resolveAttachmentDisplayName = (
  attachment: SessionMessageAttachment,
  attachmentIdx: number
): string => {
  const candidateNames = [
    attachment.name,
    getAttachmentBasename(attachment.url),
    getAttachmentBasename(attachment.relativePath),
    getAttachmentBasename(attachment.localUri),
    getAttachmentBasename(attachment.sessionAssetUri),
  ];
  for (const candidate of candidateNames) {
    if (typeof candidate !== 'string') {
      continue;
    }
    const trimmed = candidate.trim();
    if (!trimmed) {
      continue;
    }
    if (looksLikeOpaqueAttachmentName(trimmed)) {
      continue;
    }
    return trimmed;
  }
  return `${isImageAttachment(attachment) ? 'Image' : 'Attachment'} ${attachmentIdx + 1}`;
};

export type AssistantChainMessage = SessionConversation['messages'][number] & {
  tools?: ToolExecutionRecord[];
};

interface MessageItemProps {
  item: { data: AssistantChainMessage; timestamp: Date };
  index: number;
  session: SessionConversation;
  latestAssistantMessage: SessionConversation['messages'][number] | null;
  collapsedMessages: Record<string, boolean>;
  onToggleMessageCollapsed: (key: string) => void;
  formatTimestamp: (date: Date) => string;
  onToolBadgeClick?: (tool: ToolExecutionRecord) => void;
  onAssistantCardClick?: (messageKey: string, message: AssistantChainMessage) => void;
  onSubtasksClick?: (message: AssistantChainMessage) => void;
  isSessionActive: boolean;
  wasSessionManuallyStopped: boolean;
  truncateToOneLine?: boolean;
  agentName?: string | null;
  pendingToolApproval?: SessionPausedAction | null;
  approvingToolId?: string | null;
  compactSpacing?: boolean;
}

const AttachmentList = ({
  session,
  attachments,
}: {
  session: SessionConversation;
  attachments: SessionMessageAttachment[];
}) => {
  if (!attachments.length) return null;

  return (
    <div className="mt-3">
      <div className="flex flex-col gap-2">
        {attachments.map((attachment, attachmentIdx) => {
          const href = formatAttachmentUrl(session, attachment);
          const previewHref =
            formatAttachmentPreviewUrl(session, attachment) ??
            (resolveAttachmentRenderKind(attachment) === 'image' ? href : undefined);
          const displayName = resolveAttachmentDisplayName(attachment, attachmentIdx);
          const sizeLabel = formatAttachmentSize(attachment.size);
          const metaLabel = [sizeLabel, attachment.mimeType].filter(Boolean).join(' · ');
          const renderKind = resolveAttachmentRenderKind(attachment);
          const isPlayable = renderKind !== 'file' && renderKind !== 'model3d';
          const Icon =
            renderKind === 'image'
              ? ImageIcon
              : renderKind === 'audio'
                ? Music
                : renderKind === 'video'
                  ? Video
                  : renderKind === 'model3d'
                    ? Box
                    : renderKind === 'html'
                      ? FileText
                      : Paperclip;
          const key =
            attachment.sessionAssetUri ??
            attachment.relativePath ??
            attachment.url ??
            attachmentIdx;

          if (isPlayable) {
            const mediaBody = (() => {
              if (!href) {
                return <div className="px-3 py-2 text-xs text-slate-400">Asset unavailable</div>;
              }
              if (renderKind === 'image') {
                return (
                  <ExpandableSecureImage
                    src={href}
                    alt={displayName}
                    dialogTitle={displayName}
                    className="max-h-[360px] min-h-[160px] w-full rounded-b-xl object-contain bg-slate-950"
                    loading="lazy"
                    decoding="async"
                  />
                );
              }
              if (renderKind === 'audio') {
                return (
                  <div className="p-3">
                    <SecureAudio src={href} controls className="w-full" />
                  </div>
                );
              }
              if (renderKind === 'video') {
                return (
                  <ExpandableSecureVideo
                    src={href}
                    poster={previewHref}
                    dialogTitle={displayName}
                    className="max-h-[360px] w-full rounded-b-xl bg-slate-950"
                  />
                );
              }
              if (renderKind === 'html') {
                return (
                  <iframe
                    src={href}
                    title={displayName}
                    sandbox="allow-downloads allow-forms allow-popups allow-scripts"
                    className="h-[360px] w-full rounded-b-xl border-0 bg-white"
                  />
                );
              }
              return null;
            })();

            return (
              <details
                key={key}
                open={renderKind === 'image' || renderKind === 'video'}
                data-prevent-assistant-dialog
                className="overflow-hidden rounded-xl border border-slate-700/60 bg-slate-950/40 text-xs"
              >
                <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2 text-slate-200 hover:bg-slate-800/60 [&::-webkit-details-marker]:hidden">
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-slate-700/60 bg-slate-900">
                    {previewHref && renderKind !== 'audio' ? (
                      <SecureImage
                        src={previewHref}
                        alt=""
                        className="h-full w-full object-cover"
                        loading="lazy"
                        fallback={<Icon size={16} className="text-slate-300" />}
                      />
                    ) : (
                      <Icon size={16} className="text-slate-300" />
                    )}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">{displayName}</span>
                    {metaLabel ? (
                      <span className="block truncate text-[10px] text-slate-400">{metaLabel}</span>
                    ) : null}
                  </span>
                  <Play size={13} className="shrink-0 text-slate-400" />
                </summary>
                {mediaBody}
              </details>
            );
          }

          const pillClass = [
            'inline-flex w-fit items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs transition-colors',
            href ? 'chat-message-attachment-pill' : 'chat-message-attachment-pill-disabled',
          ].join(' ');
          const commonContent = (
            <>
              <Paperclip size={11} className="text-slate-400" />
              <span className="font-medium">
                {displayName.length > 24 ? `${displayName.slice(0, 21)}…` : displayName}
              </span>
              {metaLabel ? <span className="text-[10px] text-slate-400">{metaLabel}</span> : null}
            </>
          );
          if (href) {
            return (
              <a
                key={key}
                href={href}
                rel="noreferrer"
                download
                className={pillClass}
                title={`Download ${displayName}`}
                onClick={event => {
                  if (openExternalUrl(href)) {
                    event.preventDefault();
                  }
                }}
              >
                {commonContent}
              </a>
            );
          }
          return (
            <span key={key} className={pillClass} title={`${displayName} (unavailable)`}>
              {commonContent}
            </span>
          );
        })}
      </div>
    </div>
  );
};

export const MessageItem = memo(function MessageItem({
  item,
  index: _index,
  session,
  latestAssistantMessage,
  collapsedMessages: _collapsedMessages,
  onToggleMessageCollapsed: _onToggleMessageCollapsed,
  formatTimestamp,
  onToolBadgeClick,
  onAssistantCardClick,
  onSubtasksClick,
  isSessionActive,
  wasSessionManuallyStopped,
  truncateToOneLine = false,
  agentName,
  pendingToolApproval,
  approvingToolId,
  compactSpacing = false,
}: MessageItemProps) {
  const message = item.data;
  const author = getMessageAuthor(message);
  const isAgentFollowUp = message.role === 'user' && Boolean(author);
  const isReviewerMessage = author?.role === 'reviewer';
  const tools = (message.tools || []) as ToolExecutionRecord[];
  const isUserMessage = message.role === 'user' && !isAgentFollowUp;
  const isAssistantMessage = message.role === 'assistant';
  const isSystemMessage = message.role === 'system';
  const displayTimestamp = isAssistantMessage
    ? resolveAssistantCardTimestamp(item.timestamp, tools)
    : item.timestamp;
  const isLatestAssistant = Boolean(
    isAssistantMessage && isSameAssistantMessage(message, latestAssistantMessage)
  );
  const isCardInteractive = Boolean(isAssistantMessage && onAssistantCardClick);
  const assistantMessageKey = useMemo(() => {
    if (!isAssistantMessage) {
      return null;
    }
    return buildAssistantMessageKey(message);
  }, [isAssistantMessage, message]);
  const rawMessageText = resolveMessageContentText(message.content);
  const messageText = stripPastedTags(rawMessageText);

  const subtasks = Array.isArray(message.subtasks) ? message.subtasks : [];
  const containerClass =
    isAssistantMessage || isSystemMessage || isAgentFollowUp
      ? compactSpacing
        ? 'flex justify-start px-1'
        : 'flex justify-start px-1 sm:px-3'
      : compactSpacing
        ? 'flex justify-end px-1'
        : 'flex justify-end px-1 sm:px-3';
  const baseBubbleClass = isAgentFollowUp || isReviewerMessage
    ? 'chat-message-font w-full max-w-[640px] rounded-xl border border-violet-200 bg-violet-50/60 px-4 py-3 break-words text-neutral-800'
    : isAssistantMessage
      ? isCardInteractive
        ? 'chat-message-assistant-plain chat-dialog-card-interactive chat-message-font w-full pl-4 pr-1 py-3 break-words relative overflow-hidden'
        : 'chat-message-assistant-plain chat-message-font w-full pl-4 pr-1 py-3 break-words relative overflow-hidden transition-shadow'
      : 'chat-message-user-bubble chat-message-font w-full min-w-0 max-w-[640px] rounded-3xl border px-4 py-4 break-words relative overflow-hidden';
  const bubbleClass = [baseBubbleClass, isCardInteractive ? 'cursor-pointer' : '']
    .filter(Boolean)
    .join(' ');

  const handleAssistantClick = (event: React.MouseEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement | null;
    // Clicking links/buttons inside a message should not open reasoning dialog.
    const interactiveTarget = target?.closest(
      'a,button,input,textarea,select,label,[role="button"],[data-prevent-assistant-dialog]'
    );

    if (interactiveTarget && interactiveTarget !== event.currentTarget) {
      return;
    }
    if (!isCardInteractive || !onAssistantCardClick || !assistantMessageKey) {
      return;
    }
    onAssistantCardClick(assistantMessageKey, message as AssistantChainMessage);
  };

  const handleAssistantKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (!isCardInteractive) {
      return;
    }
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      if (!onAssistantCardClick || !assistantMessageKey) {
        return;
      }
      onAssistantCardClick(assistantMessageKey, message as AssistantChainMessage);
    }
  };

  const iconNode =
    isAssistantMessage || isAgentFollowUp ? (
      <Bot size={16} className="text-neutral-500" />
    ) : isUserMessage ? (
      <User size={16} className="text-sky-200" />
    ) : (
      <MessageCircle size={16} className="text-slate-400" />
    );

  const labelText =
    author?.displayName || (isAssistantMessage ? agentName || session.agentName : 'You');

  const messageType = (message as any)?.messageType as 'thought' | 'message' | undefined;
  const messageMetadata =
    message?.metadata && typeof message.metadata === 'object'
      ? (message.metadata as Record<string, unknown>)
      : undefined;
  const attachments = useMemo(
    () => collectAssistantMessageAttachments(message.attachments, messageMetadata),
    [message.attachments, messageMetadata]
  );
  const metadataMessageType =
    typeof messageMetadata?.messageType === 'string'
      ? messageMetadata.messageType.trim().toLowerCase()
      : '';
  const hasPendingRespondToUser = useMemo(() => {
    if (!isAssistantMessage) {
      return false;
    }
    return (message.tools || []).some(tool => {
      const normalizedToolId = normalizeToolIdentifier(tool.toolId || tool.toolName || '');
      if (normalizedToolId !== 'p1_system') {
        return false;
      }
      const toolArgs = tool.arguments as Record<string, unknown> | undefined;
      const toolAction =
        typeof toolArgs?.action === 'string'
          ? toolArgs.action
          : typeof (tool.metadata as Record<string, unknown> | undefined)?.action === 'string'
            ? ((tool.metadata as Record<string, unknown>)?.action as string)
            : '';
      if (toolAction !== 'respond_to_user') {
        return false;
      }
      const finalMessage =
        typeof toolArgs?.finalMessage === 'string'
          ? toolArgs.finalMessage.trim()
          : typeof (tool.result as Record<string, unknown> | undefined)?.finalMessage === 'string'
            ? ((tool.result as Record<string, unknown>)?.finalMessage as string).trim()
            : '';
      if (finalMessage) {
        return false;
      }
      return isToolExecutionPendingOrExecuting(tool);
    });
  }, [isAssistantMessage, message.tools]);
  const isFinalMessage =
    isAssistantMessage &&
    (messageType === 'message' ||
      metadataMessageType === 'message' ||
      messageMetadata?.fromRespondToUserTool === true ||
      messageMetadata?.fromRequestClarificationTool === true ||
      messageMetadata?.fromSpeakTool === true ||
      messageMetadata?.fromVoiceSpeech === true);
  const hasAttachedResponseOnlyFinalization =
    isAssistantMessage &&
    (messageMetadata?.fromRespondToUserTool === true ||
      messageMetadata?.fromRequestClarificationTool === true ||
      tools.some(isResponseOnlySystemExecution));
  const isTodoCompletionCard =
    isAssistantMessage &&
    (messageMetadata?.fromTodoCompletedTool === true ||
      messageMetadata?.source === 'todo_completed');
  const isRespondToUserReply =
    isAssistantMessage &&
    (messageMetadata?.fromRespondToUserTool === true ||
      messageMetadata?.source === 'respond_to_user');
  const completedTodoProofItems = useMemo(() => {
    // Green completion chrome is reserved for todo cards. A task-complete
    // respond_to_user reply is the final card and must not grow a nested banner.
    if (!isTodoCompletionCard || isRespondToUserReply || truncateToOneLine) return [];
    return resolveCompletedTodoProofItemsFromMetadata(messageMetadata);
  }, [isRespondToUserReply, isTodoCompletionCard, messageMetadata, truncateToOneLine]);
  const isTodoCompletedOnlyCard =
    isAssistantMessage && completedTodoProofItems.length > 0 && !messageText.trim();
  const resolvedBubbleClass = isTodoCompletedOnlyCard ? 'w-full break-words relative' : bubbleClass;
  const isTodoCardInteractive = isCardInteractive && !isTodoCompletedOnlyCard;
  const completionProofAssetIdentities = useMemo(
    () =>
      new Set(
        completedTodoProofItems
          .flatMap(item => [item.proofAssetPath, item.proofImagePath])
          .filter((value): value is string => Boolean(value))
          .map(getSessionMediaIdentity)
      ),
    [completedTodoProofItems]
  );
  const inlineMessageMediaIdentities = useMemo(
    () => getSessionMediaIdentitiesFromMarkdown(messageText),
    [messageText]
  );
  const visibleAttachments = useMemo(
    () =>
      attachments.filter(attachment => {
        const candidatePaths = [
          attachment.url,
          attachment.sessionAssetUri,
          attachment.previewUrl,
          attachment.previewSessionAssetUri,
        ];
        return !candidatePaths.some(candidate => {
          return (
            typeof candidate === 'string' &&
            (completionProofAssetIdentities.has(getSessionMediaIdentity(candidate)) ||
              inlineMessageMediaIdentities.has(getSessionMediaIdentity(candidate)))
          );
        });
      }),
    [attachments, completionProofAssetIdentities, inlineMessageMediaIdentities]
  );
  const isExplicitThought =
    isAssistantMessage &&
    (messageType === 'thought' ||
      metadataMessageType === 'thought' ||
      messageMetadata?.isReasoning === true);
  const suppressThinkingStyle = isAssistantMessage && isLatestAssistant && hasPendingRespondToUser;
  const isThought = isExplicitThought && !isFinalMessage && !suppressThinkingStyle;
  const isActiveThinkingAssistant = Boolean(
    isThought && isLatestAssistant && isSessionActive && !wasSessionManuallyStopped
  );
  const showAssistantThinkingStyle = Boolean(isThought && !isActiveThinkingAssistant);
  const thoughtClampClass = isThought ? 'line-clamp-3' : '';
  const assistantMessageTextClass = compactSpacing ? 'text-sm leading-relaxed' : 'text-sm';
  const userMessageTextClass = isAgentFollowUp
    ? 'text-neutral-800 text-sm leading-relaxed'
    : compactSpacing
      ? 'chat-message-user-text text-sm leading-relaxed'
      : 'chat-message-user-text text-sm';
  const assistantTextBaseClass = isFinalMessage
    ? `text-neutral-950 ${assistantMessageTextClass}`
    : showAssistantThinkingStyle
      ? `text-neutral-600 ${assistantMessageTextClass}`
      : `text-neutral-950 ${assistantMessageTextClass}`;
  const assistantTextClass = [
    assistantTextBaseClass,
    isActiveThinkingAssistant ? 'assistant-text-glow' : '',
  ]
    .filter(Boolean)
    .join(' ');
  const assistantTruncatedTextClass = assistantTextBaseClass;
  const isThinkingAssistant = isAssistantMessage && isThought;

  const truncatedMessageText = truncateToOneLine
    ? messageText.split('\n')[0] || messageText
    : messageText;
  const renderedContent = truncateToOneLine ? truncatedMessageText : stripPastedTags(messageText);
  const truncatedPlainText = decodeCodexMarkersForPlainText(truncatedMessageText);
  const truncatedDisplayText = isThinkingAssistant
    ? stripCodexBoldWrapper(truncatedPlainText)
    : truncatedPlainText;

  const toolDisplayList = useMemo(() => {
    const expandedTools: ToolExecutionRecord[] = filterExecuteToolsChildExecutions(
      [...tools],
      item.timestamp
    );
    const seen = new Set<string>();
    const filteredTools = expandedTools.filter((tool, toolIdx) => {
      if (!tool) {
        return false;
      }
      if (isToolExecutionHiddenFromPill(tool)) {
        return false;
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
    return reconcileAdvancedToolStatuses(filteredTools);
  }, [tools, item.timestamp]);
  const buildExecutionFromPendingApproval = useToolPresentationStore(
    (state: {
      buildExecutionFromPendingApproval: (
        pendingApproval: SessionPausedAction | null | undefined
      ) => ToolExecutionRecord | null;
    }) => state.buildExecutionFromPendingApproval
  );
  const matchesPendingApproval = useToolPresentationStore(
    (state: {
      matchesPendingApproval: (
        execution: ToolExecutionRecord,
        pendingApproval: SessionPausedAction | null | undefined
      ) => boolean;
    }) => state.matchesPendingApproval
  );
  const pendingResponseOnlyExecution = useMemo(
    () => (isLatestAssistant ? buildExecutionFromPendingApproval(pendingToolApproval) : null),
    [buildExecutionFromPendingApproval, isLatestAssistant, pendingToolApproval]
  );
  const isResponseOnlyCard =
    isFinalMessage ||
    hasAttachedResponseOnlyFinalization ||
    isResponseOnlySystemExecution(pendingResponseOnlyExecution);
  const previousToolCountRef = useRef<number>(0);
  const wasToolScrollAtEndRef = useRef(true);
  const lastToolScrollLeftRef = useRef(0);
  const handleToolPillWheel = useCallback((event: React.WheelEvent<HTMLDivElement>) => {
    if (event.shiftKey) {
      return;
    }
    const container = toolScrollContainerRef.current;
    if (!container) {
      return;
    }
    const canScroll = container.scrollWidth > container.clientWidth + 4;
    if (!canScroll) {
      return;
    }
    const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
    if (delta === 0) {
      return;
    }
    event.preventDefault();
    container.scrollLeft += delta;
    const maxScrollLeft = container.scrollWidth - container.clientWidth;
    wasToolScrollAtEndRef.current = maxScrollLeft <= 0 || container.scrollLeft >= maxScrollLeft - 8;
    lastToolScrollLeftRef.current = container.scrollLeft;
  }, []);
  const toolPillEntries = useMemo(
    () =>
      buildToolPillExecutions(toolDisplayList, item.timestamp, {
        hideFromPill: isToolExecutionHiddenFromPill,
      }),
    [item.timestamp, toolDisplayList]
  );
  const toolPillDisplayTargets = useMemo(
    () => toolPillEntries.map(entry => entry.pillTool),
    [toolPillEntries]
  );
  const rawFormattedPreviewTool = useMemo(() => {
    if (!isAssistantMessage || truncateToOneLine || isResponseOnlyCard) {
      return null;
    }
    for (let index = toolPillDisplayTargets.length - 1; index >= 0; index -= 1) {
      const candidate = toolPillDisplayTargets[index];
      if (
        candidate &&
        (!isFinalMessage || isPersistentFilePreviewExecution(candidate)) &&
        hasMeaningfulInlineFormattedPreview(candidate)
      ) {
        return candidate;
      }
    }
    const sessionPreviewTool = resolveSessionLevelAssistantPreviewTool(message, session);
    return sessionPreviewTool &&
      (!isFinalMessage || isPersistentFilePreviewExecution(sessionPreviewTool)) &&
      hasMeaningfulInlineFormattedPreview(sessionPreviewTool)
      ? sessionPreviewTool
      : null;
  }, [
    isAssistantMessage,
    isFinalMessage,
    isResponseOnlyCard,
    message,
    session,
    toolPillDisplayTargets,
    truncateToOneLine,
  ]);
  const rawFormattedPreviewToolKey = rawFormattedPreviewTool
    ? resolveToolExecutionKey(rawFormattedPreviewTool, 'formatted-preview')
    : null;
  const [formattedPreviewTool, setFormattedPreviewTool] = useState<ToolExecutionRecord | null>(
    rawFormattedPreviewTool
  );
  const formattedPreviewKeyRef = useRef<string | null>(rawFormattedPreviewToolKey);
  const retainedWaitPreview = useMemo(() => {
    if (!isWaitPreviewExecution(formattedPreviewTool)) return null;
    const index = toolPillDisplayTargets.findIndex(
      tool =>
        resolveToolExecutionKey(tool, 'formatted-preview') ===
        resolveToolExecutionKey(formattedPreviewTool!, 'formatted-preview')
    );
    for (let previous = index - 1; previous >= 0; previous -= 1) {
      const tool = toolPillDisplayTargets[previous];
      if (!isWaitPreviewExecution(tool) && hasMeaningfulInlineFormattedPreview(tool)) return tool;
    }
    const waitTime = resolveToolExecutionTimestamp(formattedPreviewTool!);
    if (waitTime === null) return null;
    return (
      [...(session.toolExecutions ?? [])]
        .filter(
          tool =>
            !isWaitPreviewExecution(tool) &&
            !isToolExecutionHiddenFromPill(tool) &&
            hasMeaningfulInlineFormattedPreview(tool) &&
            resolveToolExecutionTimestamp(tool) !== null &&
            resolveToolExecutionTimestamp(tool)! <= waitTime
        )
        .sort(
          (left, right) =>
            (resolveToolExecutionTimestamp(right) ?? 0) - (resolveToolExecutionTimestamp(left) ?? 0)
        )[0] ?? null
    );
  }, [formattedPreviewTool, toolPillDisplayTargets, session.toolExecutions]);
  const formattedPreviewShownAtRef = useRef<number>(rawFormattedPreviewToolKey ? Date.now() : 0);
  const userPinnedPreviewKeyRef = useRef<string | null>(null);

  const showToolPreviewInTimeline = useCallback((tool: ToolExecutionRecord) => {
    if (!hasMeaningfulInlineFormattedPreview(tool)) {
      return;
    }
    const key = resolveToolExecutionKey(tool, 'formatted-preview');
    userPinnedPreviewKeyRef.current = key;
    formattedPreviewKeyRef.current = key;
    formattedPreviewShownAtRef.current = Date.now();
    setFormattedPreviewTool(tool);
  }, []);

  useEffect(() => {
    const pinnedKey = userPinnedPreviewKeyRef.current;
    if (pinnedKey) {
      const pinnedTool = toolPillDisplayTargets.find(
        tool => resolveToolExecutionKey(tool, 'formatted-preview') === pinnedKey
      );
      if (pinnedTool && hasMeaningfulInlineFormattedPreview(pinnedTool)) {
        formattedPreviewKeyRef.current = pinnedKey;
        setFormattedPreviewTool(previous => (previous === pinnedTool ? previous : pinnedTool));
        return;
      }
      userPinnedPreviewKeyRef.current = null;
    }

    const currentKey = formattedPreviewKeyRef.current;
    if (currentKey === rawFormattedPreviewToolKey) {
      setFormattedPreviewTool(previous =>
        previous === rawFormattedPreviewTool ? previous : rawFormattedPreviewTool
      );
      return;
    }

    const now = Date.now();
    const shownAt = formattedPreviewShownAtRef.current;
    const hasVisiblePreview = Boolean(currentKey);
    const elapsed = shownAt > 0 ? now - shownAt : TOOL_PREVIEW_MIN_VISIBLE_MS;
    const delay =
      hasVisiblePreview && elapsed < TOOL_PREVIEW_MIN_VISIBLE_MS
        ? TOOL_PREVIEW_MIN_VISIBLE_MS - elapsed
        : 0;

    const applyPreview = () => {
      formattedPreviewKeyRef.current = rawFormattedPreviewToolKey;
      formattedPreviewShownAtRef.current = rawFormattedPreviewToolKey ? Date.now() : 0;
      setFormattedPreviewTool(previous =>
        previous === rawFormattedPreviewTool ? previous : rawFormattedPreviewTool
      );
    };

    if (delay <= 0) {
      applyPreview();
      return;
    }

    const timeout = window.setTimeout(applyPreview, delay);
    return () => {
      window.clearTimeout(timeout);
    };
  }, [rawFormattedPreviewTool, rawFormattedPreviewToolKey, toolPillDisplayTargets]);

  useEffect(() => {
    const container = toolScrollContainerRef.current;
    if (!container) {
      return;
    }
    const wheelHandler = (event: WheelEvent) => {
      if (event.shiftKey) {
        return;
      }
      const canScroll = container.scrollWidth > container.clientWidth + 4;
      if (!canScroll) {
        return;
      }
      const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
      if (delta === 0) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      container.scrollLeft += delta;
      const maxScrollLeft = container.scrollWidth - container.clientWidth;
      wasToolScrollAtEndRef.current =
        maxScrollLeft <= 0 || container.scrollLeft >= maxScrollLeft - 8;
      lastToolScrollLeftRef.current = container.scrollLeft;
    };
    container.addEventListener('wheel', wheelHandler, { passive: false });
    return () => {
      container.removeEventListener('wheel', wheelHandler as EventListener);
    };
  }, [toolPillEntries.length]);
  const hasPendingToolPill = useMemo(() => {
    const hasPendingApproval =
      pendingToolApproval?.status === 'pending' && pendingToolApproval.type === 'tool';
    const hasPendingExecution = toolPillDisplayTargets.some(tool => {
      const executionStatus = tool.toolExecutionContext?.status;
      return (
        executionStatus === 'pending' ||
        executionStatus === 'executing' ||
        tool.approvalStatus === 'pending' ||
        matchesPendingApproval(tool, pendingToolApproval)
      );
    });
    return Boolean(hasPendingApproval || hasPendingExecution);
  }, [matchesPendingApproval, pendingToolApproval, toolPillDisplayTargets]);

  useLayoutEffect(() => {
    if (!isAssistantMessage) {
      previousToolCountRef.current = toolPillEntries.length;
      return;
    }
    const container = toolScrollContainerRef.current;
    if (!container) {
      previousToolCountRef.current = toolPillEntries.length;
      return;
    }
    const hasNewTool = toolPillEntries.length > previousToolCountRef.current;
    if (hasNewTool && wasToolScrollAtEndRef.current) {
      requestAnimationFrame(() => {
        container.scrollTo({ left: container.scrollWidth, behavior: 'smooth' });
      });
    }
    previousToolCountRef.current = toolPillEntries.length;
  }, [isAssistantMessage, toolPillEntries.length]);

  useLayoutEffect(() => {
    if (!isAssistantMessage) {
      return;
    }
    const container = toolScrollContainerRef.current;
    if (!container) {
      return;
    }
    if (wasToolScrollAtEndRef.current) {
      container.scrollLeft = container.scrollWidth;
      lastToolScrollLeftRef.current = container.scrollLeft;
      return;
    }
    if (lastToolScrollLeftRef.current > 0 && container.scrollLeft === 0) {
      container.scrollLeft = Math.min(lastToolScrollLeftRef.current, container.scrollWidth);
    }
  }, [hasPendingToolPill, isAssistantMessage, toolPillEntries.length]);

  useEffect(() => {
    if (!isAssistantMessage || !hasPendingToolPill) {
      return;
    }
    const container = toolScrollContainerRef.current;
    if (!container) {
      return;
    }
    requestAnimationFrame(() => {
      container.scrollTo({ left: container.scrollWidth, behavior: 'smooth' });
    });
  }, [hasPendingToolPill, isAssistantMessage]);

  const toolScrollContainerRef = useRef<HTMLDivElement | null>(null);
  const isToolPillApproving = useCallback(
    (pillTool: ToolExecutionRecord, sourceTool: ToolExecutionRecord): boolean => {
      if (!approvingToolId) {
        return false;
      }
      const metadata =
        pillTool.metadata && typeof pillTool.metadata === 'object'
          ? (pillTool.metadata as Record<string, unknown>)
          : null;
      const candidateIds = [
        pillTool.toolUseId,
        pillTool.id,
        sourceTool.toolUseId,
        sourceTool.id,
        typeof metadata?.nestedExecutionId === 'string' ? metadata.nestedExecutionId : null,
        typeof metadata?.executeToolsParentExecutionId === 'string'
          ? metadata.executeToolsParentExecutionId
          : null,
        typeof metadata?.parentExecutionId === 'string' ? metadata.parentExecutionId : null,
      ].filter((value): value is string => typeof value === 'string' && value.trim().length > 0);
      return candidateIds.includes(approvingToolId);
    },
    [approvingToolId]
  );

  return (
    <div className={containerClass}>
      <div
        className={resolvedBubbleClass}
        data-message-author={author?.id}
        data-agent-follow-up={isAgentFollowUp || undefined}
        role={isTodoCardInteractive ? 'button' : undefined}
        tabIndex={isTodoCardInteractive ? 0 : undefined}
        onClick={isTodoCardInteractive ? handleAssistantClick : undefined}
        onKeyDown={isTodoCardInteractive ? handleAssistantKeyDown : undefined}
      >
        <div
          className="relative z-10"
          {...(isTodoCompletedOnlyCard ? { 'data-todo-completed-only-card': true } : {})}
        >
          {isTodoCompletedOnlyCard ? null : (
            <>
              <div className="mb-2 flex items-center gap-2 text-xs uppercase tracking-wide text-neutral-500">
                {iconNode}
                <span
                  className={
                    isAssistantMessage || isAgentFollowUp
                      ? 'text-neutral-700 font-semibold'
                      : isUserMessage
                        ? 'chat-message-user-text font-semibold'
                        : 'text-slate-300 font-semibold'
                  }
                >
                  {labelText}
                </span>
                <span className="text-[11px] text-neutral-400">
                  {formatTimestamp(displayTimestamp)}
                </span>
              </div>

              <div className={truncateToOneLine ? 'relative min-w-0' : 'relative break-words'}>
                {truncateToOneLine ? (
                  <div
                    className={`min-w-0 w-full overflow-hidden whitespace-nowrap text-ellipsis ${
                      isAssistantMessage ? assistantTruncatedTextClass : userMessageTextClass
                    }`}
                  >
                    {isAssistantMessage && isActiveThinkingAssistant ? (
                      <span className="assistant-text-glow inline-block">
                        {truncatedDisplayText}
                      </span>
                    ) : (
                      truncatedDisplayText
                    )}
                  </div>
                ) : isAssistantMessage && hasMarkdown(messageText) && !isThinkingAssistant ? (
                  <MarkdownRenderer
                    content={renderedContent}
                    sessionResourceScope={{
                      agentId: session.agentId,
                      sessionId: session.id,
                      workspaceId: session.sessionContext?.workspaceId,
                    }}
                    inlineMediaExclusions={completedTodoProofItems
                      .map(item => item.proofAssetPath)
                      .filter((path): path is string => Boolean(path))}
                    className={`prose prose-neutral prose-xs max-w-none break-words ${thoughtClampClass} ${
                      isAssistantMessage ? assistantTextClass : userMessageTextClass
                    }`}
                    enableBreaks
                  />
                ) : (
                  <div
                    className={`whitespace-pre-wrap break-words ${thoughtClampClass} ${
                      isAssistantMessage ? assistantTextClass : userMessageTextClass
                    }`}
                  >
                    {isThinkingAssistant
                      ? stripCodexBoldWrapper(decodeCodexMarkersForPlainText(truncatedMessageText))
                      : decodeCodexMarkersForPlainText(truncatedMessageText)}
                  </div>
                )}
              </div>
            </>
          )}

          {completedTodoProofItems.length > 0 ? (
            <div
              data-prevent-assistant-dialog
              data-completed-todo-proof-card
              className={`${isTodoCompletedOnlyCard ? '' : 'mt-3 '}rounded-lg border border-neutral-200 bg-neutral-50 px-3 py-2 text-xs text-neutral-700`}
            >
              <ul className="space-y-1">
                {completedTodoProofItems.map(item => (
                  <li
                    key={item.id}
                    data-completion-kind={item.kind ?? 'todo'}
                    className="flex items-start gap-2"
                  >
                    <CheckCircle2 size={12} className="mt-0.5 shrink-0 text-emerald-600" />
                    <div className="min-w-0 flex-1">
                      <div>
                        <span>{item.content}</span>
                        {item.completionSummary ? (
                          <p className="mt-1 text-[11px] leading-relaxed text-neutral-600">
                            {item.completionSummary}
                          </p>
                        ) : null}
                      </div>
                      {item.proofAssetPath || item.proofImagePath ? (
                        <div className="mt-2 overflow-hidden rounded-md border border-neutral-200 bg-white/70">
                          {item.proofMimeType?.startsWith('video/') ||
                          /\.(?:mp4|m4v|mov|webm|ogv)(?:[?#]|$)/i.test(
                            item.proofAssetPath || ''
                          ) ? (
                            <ExpandableSecureVideo
                              src={item.proofAssetPath || item.proofImagePath}
                              dialogTitle={item.content}
                              className="max-h-64 w-full bg-black object-contain"
                              aria-label={item.content}
                            />
                          ) : item.proofMimeType?.startsWith('audio/') ||
                            /\.(?:aac|flac|m4a|mp3|oga|ogg|wav)(?:[?#]|$)/i.test(
                              item.proofAssetPath || ''
                            ) ? (
                            <div className="space-y-2 p-2">
                              {item.proofImagePath ? (
                                <ExpandableSecureImage
                                  src={item.proofImagePath}
                                  alt={item.content}
                                  dialogTitle={item.content}
                                  className="max-h-40 w-full object-contain"
                                  loading="lazy"
                                />
                              ) : null}
                              <SecureAudio
                                src={item.proofAssetPath || item.proofImagePath}
                                controls
                                preload="metadata"
                                className="w-full"
                                aria-label={item.content}
                              />
                            </div>
                          ) : (
                            <ExpandableSecureImage
                              // Keep the scoped asset mounted while remote auth is bootstrapping.
                              // SecureImage subscribes to auth readiness and resolves/retries the
                              // path; resolving here would return undefined once and permanently
                              // omit the image from this completed card.
                              src={item.proofImagePath}
                              alt={item.content}
                              dialogTitle={item.content}
                              className="max-h-48 w-full object-contain"
                              loading="lazy"
                            />
                          )}
                        </div>
                      ) : null}
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          <AttachmentList session={session} attachments={visibleAttachments} />

          {(() => {
            if (isResponseOnlyCard) {
              return null;
            }
            const hasPendingTool = Boolean(
              pendingToolApproval &&
              pendingToolApproval.status === 'pending' &&
              pendingToolApproval.type === 'tool' &&
              pendingToolApproval.tool
            );
            const existingToolMatchesPending =
              hasPendingTool &&
              (toolDisplayList.some(tool => matchesPendingApproval(tool, pendingToolApproval)) ||
                toolPillDisplayTargets.some(tool =>
                  matchesPendingApproval(tool, pendingToolApproval)
                ));
            const showSyntheticPill =
              isLatestAssistant && hasPendingTool && !existingToolMatchesPending;
            const syntheticToolPillEntries =
              showSyntheticPill && pendingToolApproval?.tool
                ? (() => {
                    const syntheticExecution =
                      buildExecutionFromPendingApproval(pendingToolApproval);
                    if (!syntheticExecution) {
                      return [];
                    }
                    if (isSystemExecuteToolsTool(syntheticExecution)) {
                      return buildToolPillExecutions([syntheticExecution], item.timestamp, {
                        hideFromPill: isToolExecutionHiddenFromPill,
                      });
                    }
                    if (isToolExecutionHiddenFromPill(syntheticExecution)) {
                      return [];
                    }
                    return [
                      {
                        pillTool: syntheticExecution,
                        sourceTool: syntheticExecution,
                        sourceToolIndex: toolPillEntries.length,
                      },
                    ];
                  })()
                : [];
            const renderedPillEntries = [
              ...toolPillEntries,
              ...(isFinalMessage ? [] : syntheticToolPillEntries),
            ];
            const showToolsSection =
              renderedPillEntries.length > 0 || Boolean(formattedPreviewTool);

            if (!showToolsSection) {
              return null;
            }

            return (
              <>
                {renderedPillEntries.length > 0 ? (
                  <div
                    ref={toolScrollContainerRef}
                    className="mt-3 flex flex-nowrap items-center gap-2 overflow-x-auto scrollbar-thin scrollbar-thumb-slate-700/40 scrollbar-track-transparent"
                    onScroll={event => {
                      const container = event.currentTarget;
                      const maxScrollLeft = container.scrollWidth - container.clientWidth;
                      wasToolScrollAtEndRef.current =
                        maxScrollLeft <= 0 || container.scrollLeft >= maxScrollLeft - 8;
                      lastToolScrollLeftRef.current = container.scrollLeft;
                    }}
                    onWheel={handleToolPillWheel}
                    onWheelCapture={handleToolPillWheel}
                  >
                    {renderedPillEntries.map((entry, pillIdx) => {
                      const isApproving = isToolPillApproving(entry.pillTool, entry.sourceTool);
                      const entryMetadata =
                        entry.pillTool.metadata && typeof entry.pillTool.metadata === 'object'
                          ? (entry.pillTool.metadata as Record<string, unknown>)
                          : null;
                      const nestedExecutionId =
                        typeof entryMetadata?.nestedExecutionId === 'string'
                          ? entryMetadata.nestedExecutionId
                          : '';
                      return (
                        <ToolExecutionPill
                          key={`${entry.sourceTool.toolUseId || entry.sourceTool.id || entry.sourceTool.toolId || entry.sourceTool.toolName || 'source_tool'}-${nestedExecutionId || entry.pillTool.toolUseId || entry.pillTool.id || entry.pillTool.toolId || entry.pillTool.toolName || 'pill_tool'}-${pillIdx}`}
                          tool={entry.pillTool}
                          toolIndex={entry.sourceToolIndex}
                          pendingToolApproval={pendingToolApproval}
                          isApproving={isApproving}
                          executeToolsChildren={entry.executeToolsChildren}
                          onToolClick={clickedTool => {
                            showToolPreviewInTimeline(clickedTool);
                            onToolBadgeClick?.(clickedTool);
                          }}
                        />
                      );
                    })}
                  </div>
                ) : null}
                {formattedPreviewTool ? (
                  <div
                    data-prevent-assistant-dialog
                    data-timeline-tool-preview-card
                    className={`relative mt-3 w-full max-w-[56rem] overflow-hidden rounded-[14px] text-neutral-900 ${COMPACT_TOOL_PREVIEW_HEIGHT_CLASS}`}
                  >
                    <div className="h-full overflow-hidden">
                      <TimelineToolPreviewProvider>
                        <FormattedToolRequestAndResponse
                          execution={retainedWaitPreview ?? formattedPreviewTool}
                          showRequest={true}
                          showResponse={true}
                          sessionId={session.id}
                        />
                      </TimelineToolPreviewProvider>
                    </div>
                    {retainedWaitPreview && <WaitPreviewBadge execution={formattedPreviewTool} />}
                  </div>
                ) : null}
              </>
            );
          })()}

          {isAssistantMessage && subtasks.length > 0 && onSubtasksClick ? (
            <button
              type="button"
              data-prevent-assistant-dialog
              onClick={() => onSubtasksClick?.(message as AssistantChainMessage)}
              className="mt-3 flex w-full items-center gap-2 text-left text-xs transition focus:outline-none focus:ring-2 focus:ring-sky-400/40"
              title="Open subtasks"
            >
              <span className="flex shrink-0 -space-x-1.5" aria-hidden="true">
                {subtasks.slice(0, 3).map((subtask, index) => (
                  <span
                    key={`${subtask.childAgentId}:${subtask.childSessionId}:${index}`}
                    className="inline-flex h-5 w-5 items-center justify-center rounded-full border border-slate-950 bg-slate-800 text-sky-200 shadow-sm"
                  >
                    <ToolIcon
                      presentation={resolveSubtaskIconPresentation(subtask)}
                      iconClassName="h-3 w-3 rounded-sm"
                    />
                  </span>
                ))}
              </span>
              <span className="font-medium text-sky-300 hover:text-sky-200 hover:underline">
                {subtasks.length} {subtasks.length === 1 ? 'subtask' : 'subtasks'}
              </span>
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
});

MessageItem.displayName = 'MessageItem';

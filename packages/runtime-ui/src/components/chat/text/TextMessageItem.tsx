/* eslint-disable max-lines */
import { SESSION_ASSET_SCHEME, resolveSessionAssetSrc } from '@/components/shared/SecureMedia';
import { TaskActivityCard } from '../shared/TaskActivityCard';
import { ExpandableText } from '../../shared/ExpandableText';
import { isManualTodoProofImage } from '../shared/todoActions';
import { TaskLifecycleCard } from '../shared/TaskLifecycleCard';
import { AgentHintCard } from './AgentHintCard';
import './chat-message-appearance.css';

import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

import type {
  SessionConversation,
  SessionMessageAttachment,
  SessionPausedAction,
  ToolExecutionRecord,
} from '@aglit-ai/types';
import {
  Box,
  CalendarClock,
  ChevronRight,
  CircleAlert,
  CheckCircle2,
  Download,
  ListChecks,
  FileText,
  ImageIcon,
  Music,
  Maximize2,
  Play,
  RotateCcw,
  Video,
} from 'lucide-react';

import { useAuthenticatedUser } from '../../../hooks/useAuth';
import { useLiveStreamStore } from '../../../stores/liveStreamStore';
import { useToolPresentationStore } from '../../../stores/toolPresentationStore';
import { openExternalUrl } from '../../../utils/externalLinks';
import { requesterEmailFromSession } from '../../../utils/sessionParticipants';
import { LocalFileLink, parseLocalFileLink } from '../../LocalFileLink';
import type { SessionResourceScope } from '../live-stream/SessionResourceLink';
import MarkdownRenderer, {
  getSessionMediaIdentitiesFromMarkdown,
  getSessionMediaIdentity,
} from '../../MarkdownRenderer';
import { ExpandableSecureImage, ExpandableSecureVideo, openExpandableMediaDialog } from '../../shared/ExpandableSecureMedia';
import { SecureAudio, SecureImage } from '../../shared/SecureMedia';
import { FormattedToolRequestAndResponse, hasFormattedView } from '../FormattedToolRequestAndResponse';
import { stripPastedTags } from '../PastedContentInput';
import { ChatParticipantAvatar } from '../shared/ChatParticipantAvatar';
import { ToolExecutionPill, isToolExecutionHiddenFromPill } from '../shared/ToolExecutionPill';
import { TaskCard } from '../../tasks/TaskCard';
import {
  buildToolPillExecutions,
  filterExecuteToolsChildExecutions,
  isSystemExecuteToolsTool,
} from '../shared/executeToolsModel';
import { isToolExecutionPendingOrExecuting } from '../shared/toolExecutionStatus';
import { TimelinePreviewViewport } from '../tool-previews/TimelinePreviewViewport';
import { normalizeToolIdentifier, resolveToolExecutionKey } from '../toolIdentifiers';
import { isTaskAssignment } from '../tools/response/system/TaskAssignmentPreview';
import { isTaskMessage, TaskMessagePreview } from '../tools/response/system/TaskMessagePreview';
import { ChatCard, getChatCardBubbleClass } from './ChatCard';
import { MessageOriginLink } from './MessageOriginLink';
import { TimelineToolTransition } from './TimelineToolTransition';
import { isWaitPreviewExecution } from './WaitPreviewBadge';
import { HoverScrollTitle } from '../shared/HoverScrollTitle';
import { timelineModelLabel } from '../timelineModelLabel';
import { resolveAssistantCardTimestamp } from './assistantCardTimestamp';
import { getChatCardKind, isAgentOutputCard } from './chatCardModel';
import { isBackgroundChatFailure } from '@aglit-ai/runtime-api/provider/conversation-history';
import {
  collectAssistantMessageAttachments,
  resolveCompletedTodoProofItem,
  resolveCompletedTodoProofItemsFromMetadata,
  resolveTodoProofImagePath,
} from './completedTodoProofItems';
import { getMessageAuthor, resolveMessageSenderLabel } from './messageAuthor';
import {
  decodeCodexMarkersForPlainText,
  hasMarkdown,
  stripCodexBoldWrapper,
} from './textMessageFormatting';
import { getToolPillMouseWheelDelta } from './toolPillWheel';
import {
  getProviderErrorMetadata,
  ProviderErrorCard,
  resolveProviderErrorKind,
} from '../shared/ProviderErrorCard';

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
      ['view', 'search', 'search_paths', 'search_content', 'update', 'patch', 'revert'].includes(
        fileAction ?? ''
      ))
  );
};

const hasMeaningfulInlineFormattedPreview = (execution: ToolExecutionRecord): boolean => {
  // Native audit arguments are diagnostic hashes and method identifiers, not
  // a user-facing result. Keep them accessible through the tool details.
  if (getRecord(execution.metadata)?.source === 'open_automation') {
    return false;
  }
  if (!hasFormattedView(execution) || resolveCompletedTodoProofItem(execution)) {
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

export const resolveMessageContentText = (content: unknown, depth = 0): string => {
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

const DESKTOP_RESTART_NOTICE =
  'A Desktop restart interrupted this turn. Continue the unfinished work in this chat. Check the existing conversation and the results of in-progress tools before repeating an operation. Check current approval and question requests; if a request was lost during restart, ask again. A restart does not grant approval.';

// The provider prompt module is Node CommonJS and cannot load in the browser;
// the suffix match below already tolerates an attribution prefix.
const visibleDesktopRestartText = (value: string): string =>
  typeof value === 'string' ? value.trim() : '';

export const isDesktopRestartNotice = (message: {
  role?: string;
  content?: unknown;
}): boolean => {
  if (message.role !== 'user') return false;
  const text = visibleDesktopRestartText(resolveMessageContentText(message.content));
  if (text === DESKTOP_RESTART_NOTICE) return true;
  const notice = text.indexOf(DESKTOP_RESTART_NOTICE);
  return notice >= 0 && text.slice(notice + DESKTOP_RESTART_NOTICE.length).trim() === '';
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
  deviceId?: string | null;
  item: { data: AssistantChainMessage; timestamp: Date };
  index: number;
  session: SessionConversation;
  latestAssistantMessage: SessionConversation['messages'][number] | null;
  collapsedMessages: Record<string, boolean>;
  onToggleMessageCollapsed: (key: string) => void;
  formatTimestamp: (date: Date) => string;
  onToolBadgeClick?: (tool: ToolExecutionRecord) => void;
  onAssistantCardClick?: (messageKey: string, message: AssistantChainMessage) => void;
  isSessionActive: boolean;
  wasSessionManuallyStopped: boolean;
  truncateToOneLine?: boolean;
  compactReasoningDurationMs?: number | null;
  /** Tools used during the compact activity segment, shown beside its duration. */
  compactReasoningToolCount?: number | null;
  agentName?: string | null;
  pendingToolApproval?: SessionPausedAction | null;
  approvingToolId?: string | null;
  compactSpacing?: boolean;
}

export function ChatMessageSender({ role, name, title, details, origin }: {
  role: SessionConversation['messages'][number]['role'];
  name: string;
  title?: string;
  details?: string;
  origin?: React.ReactNode;
}) {
  return (
    <div data-message-sender-row="" data-sender-role={role} className="mb-2 flex min-w-0 items-center gap-1.5 text-xs text-neutral-500">
      <ChatParticipantAvatar name={name || 'Participant'} compact />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 leading-3">
          <span className={role === 'assistant' ? 'text-neutral-700 font-semibold'
            : role === 'user' ? 'chat-message-user-text font-semibold' : 'text-slate-300 font-semibold'} title={title}>
            {name}
          </span>
          {details && <span data-message-timestamp="" className="min-w-0 flex-1 text-[11px] text-neutral-400 [@media(hover:hover)]:group-hover/message-card:!block group-focus-visible/message-card:!block [@media(hover:none)]:group-focus-within/message-card:!block">
            <HoverScrollTitle holdToScroll>{details}</HoverScrollTitle>
          </span>}
        </div>
        {origin}
      </div>
    </div>
  );
}

export const formatWorkedDuration = (durationMs: number): string => {
  const seconds = Math.max(1, Math.round(durationMs / 1000));
  if (seconds < 60) {
    return `${seconds} ${seconds === 1 ? 'second' : 'seconds'}`;
  }
  const minutes = Math.max(1, Math.round(seconds / 60));
  return `${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`;
};

const ATTACHMENT_CARD_CLASS =
  'w-full overflow-hidden rounded-xl border border-[var(--aglit-line-soft)] bg-[var(--aglit-color-surface)] text-left text-xs text-[var(--aglit-color-text)] no-underline';
const ATTACHMENT_ROW_CLASS =
  'flex max-w-sm items-center gap-3 p-2 pr-3 transition-colors hover:bg-[var(--aglit-color-raised)] focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--aglit-color-focus)]';
const ATTACHMENT_ICON_CLASS =
  'flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-[var(--aglit-color-raised)] text-[var(--aglit-color-secondary)]';

const AttachmentList = ({
  session,
  scope,
  attachments,
  collapseMedia = false,
  showImages = false,
}: {
  session: SessionConversation;
  scope: SessionResourceScope;
  attachments: SessionMessageAttachment[];
  collapseMedia?: boolean;
  /** Show images as pictures, as assistant messages do, instead of file rows. */
  showImages?: boolean;
}) => {
  if (!attachments.length) return null;

  const images = showImages
    ? attachments.flatMap((attachment, index) => {
        const src = isImageAttachment(attachment) ? formatAttachmentUrl(session, attachment) : undefined;
        return src ? [{ attachment, src, name: resolveAttachmentDisplayName(attachment, index) }] : [];
      })
    : [];
  const pictured = new Set(images.map(image => image.attachment));

  return (
    <div className="mt-3 space-y-2">
      {images.length === 1 ? (
        <ExpandableSecureImage
          src={images[0].src}
          alt={images[0].name}
          dialogTitle={images[0].name}
          containerClassName="w-fit border border-[var(--aglit-line-soft)]"
          className="block h-auto max-h-80 w-auto max-w-full object-contain"
          loading="lazy"
          fallback={<span className="block h-40 w-60 max-w-full bg-[var(--aglit-color-raised)]" aria-hidden="true" />}
        />
      ) : images.length > 1 ? (
        <div className={`grid gap-2 ${images.length === 2 || images.length === 4 ? 'grid-cols-2' : 'grid-cols-3'}`}>
          {images.map(({ src, name }, index) => (
            <ExpandableSecureImage
              key={`${src}:${index}`}
              src={src}
              alt={name}
              dialogTitle={name}
              title={name}
              containerClassName="aspect-[4/3] w-full border border-[var(--aglit-line-soft)]"
              className="block h-full w-full object-cover object-top"
              loading="lazy"
              fallback={<span className="block h-full w-full bg-[var(--aglit-color-raised)]" aria-hidden="true" />}
            />
          ))}
        </div>
      ) : null}
      <div className="flex flex-col gap-2 empty:hidden">
        {attachments.map((attachment, attachmentIdx) => {
          if (pictured.has(attachment)) return null;
          const href = formatAttachmentUrl(session, attachment);
          const previewHref =
            formatAttachmentPreviewUrl(session, attachment) ??
            (resolveAttachmentRenderKind(attachment) === 'image' ? href : undefined);
          const displayName = resolveAttachmentDisplayName(attachment, attachmentIdx);
          const sizeLabel = formatAttachmentSize(attachment.size);
          const extension = displayName.includes('.') ? getAttachmentExtension({ name: displayName }) : '';
          const typeLabel = /^[a-z0-9]{1,8}$/.test(extension)
            ? extension.toUpperCase()
            : attachment.mimeType;
          const metaLabel = [typeLabel, sizeLabel].filter(Boolean).join(' · ');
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
                    : FileText;
          const key =
            attachment.sessionAssetUri ??
            attachment.relativePath ??
            attachment.url ??
            attachmentIdx;
          const rowContent = (
            <>
              <span className={ATTACHMENT_ICON_CLASS}>
                {previewHref && renderKind !== 'audio' ? (
                  <SecureImage
                    src={previewHref}
                    alt=""
                    className="h-full w-full object-cover"
                    loading="lazy"
                    fallback={<Icon size={16} />}
                  />
                ) : (
                  <Icon size={16} />
                )}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium">{displayName}</span>
                {metaLabel ? (
                  <span className="block truncate text-[11px] text-[var(--aglit-color-secondary)]">{metaLabel}</span>
                ) : null}
              </span>
            </>
          );

          // Some p1_chat messages carry only a local path. Use the same explicit
          // user-initiated read as a Markdown file link, never fetch the path as a URL.
          if (!href && 'path' in attachment && typeof attachment.path === 'string') {
            const path = encodeURI(attachment.path);
            if (parseLocalFileLink(path)) {
              return (
                <LocalFileLink key={JSON.stringify([scope, path, key])} href={path} scope={scope}
                  className={`${ATTACHMENT_CARD_CLASS} ${ATTACHMENT_ROW_CLASS}`}>
                  {rowContent}
                </LocalFileLink>
              );
            }
          }
          if (renderKind === 'image') {
            return (
              <button
                key={key}
                type="button"
                data-prevent-assistant-dialog
                aria-label={`Expand preview: ${displayName}`}
                disabled={!href}
                onClick={event => {
                  event.stopPropagation();
                  if (href) openExpandableMediaDialog({ src: href, kind: 'image', title: displayName });
                }}
                className={`${ATTACHMENT_CARD_CLASS} ${ATTACHMENT_ROW_CLASS} disabled:opacity-50`}
              >
                {rowContent}
                <Maximize2 size={14} className="shrink-0 text-[var(--aglit-color-secondary)]" />
              </button>
            );
          }

          if (isPlayable) {
            const mediaBody = (() => {
              if (!href) {
                return <div className="px-3 py-2 text-xs text-slate-400">Asset unavailable</div>;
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
                open={!collapseMedia && renderKind === 'video'}
                data-prevent-assistant-dialog
                className={ATTACHMENT_CARD_CLASS}
              >
                <summary className={`${ATTACHMENT_ROW_CLASS} !max-w-none cursor-pointer list-none [&::-webkit-details-marker]:hidden`}>
                  {rowContent}
                  <Play size={14} className="shrink-0 text-[var(--aglit-color-secondary)]" />
                </summary>
                {mediaBody}
              </details>
            );
          }

          if (href) {
            return (
              <a
                key={key}
                href={href}
                rel="noreferrer"
                download
                className={`${ATTACHMENT_CARD_CLASS} ${ATTACHMENT_ROW_CLASS}`}
                title={`Download ${displayName}`}
                onClick={event => {
                  if (openExternalUrl(href)) {
                    event.preventDefault();
                  }
                }}
              >
                {rowContent}
                <Download size={14} className="shrink-0 text-[var(--aglit-color-secondary)]" />
              </a>
            );
          }
          return (
            <div key={key} className={`${ATTACHMENT_CARD_CLASS} flex max-w-sm items-center gap-3 p-2 opacity-60`} title={`${displayName} (unavailable)`}>
              {rowContent}
            </div>
          );
        })}
      </div>
    </div>
  );
};

export const MessageItem = memo(function MessageItem(props: MessageItemProps) {
  const message = props.item.data;
  const metadata = message.metadata;
  const author = getMessageAuthor(message);
  const providerError = message.role === 'assistant'
    ? getProviderErrorMetadata(metadata as Record<string, unknown> | undefined)
    : null;
  if (providerError) {
    const text = resolveMessageContentText(message.content);
    return (
      <div className="flex justify-start px-1 sm:px-3" data-provider-error-entry>
        <ProviderErrorCard
          provider={providerError.provider}
          model={providerError.model}
          kind={resolveProviderErrorKind(providerError.eventType, text)}
          message={text}
        />
      </div>
    );
  }
  if (isBackgroundChatFailure(message)) {
    return (
      <div role="status" className="px-1 sm:px-3">
        <TaskActivityCard icon={CircleAlert} navigation={null}>
          <span>The run failed before completing.</span>
        </TaskActivityCard>
      </div>
    );
  }
  const isTaskRunPrompt = message.role === 'user' &&
    metadata?.source === 'p1_chat' && metadata?.sourceDetail === 'background_task_execution';
  if (isTaskRunPrompt) {
    return (
      <aside aria-label="Task run" className="px-1 sm:px-3">
        <TaskActivityCard icon={CalendarClock} navigation={null}>
          <p className="whitespace-pre-wrap">
            <strong className="text-[11px] font-semibold">Task run</strong>{' '}
            {stripPastedTags(resolveMessageContentText(message.content))}
          </p>
        </TaskActivityCard>
      </aside>
    );
  }
  const isTaskAutomation = message.role === 'user' && (
    // Native user items need no agent identity to present a hint as task activity.
    /^Hint:\s/.test(resolveMessageContentText(message.content)) ||
    // Older native history pages retain the verified author but omit source.
    (author?.id === 'task-automation' && author.role === 'automation') ||
    metadata?.source === 'pending_todo_automation'
  );
  if (isTaskAutomation) {
    return (
      <AgentHintCard text={stripPastedTags(resolveMessageContentText(message.content))} />
    );
  }
  if (isDesktopRestartNotice(message)) {
    return (
      <div className="px-1 sm:px-3" data-desktop-restart-entry>
        <TaskActivityCard icon={RotateCcw} navigation={null}>
          <span className="whitespace-pre-wrap">{DESKTOP_RESTART_NOTICE}</span>
        </TaskActivityCard>
      </div>
    );
  }
  if (props.item.data.metadata?.source === 'task_message') {
    return (
      <div className="px-1 sm:px-3" data-task-message-entry>
        <TaskMessagePreview
          args={{}}
          result={null}
          _meta={props.item.data.metadata}
          fallbackText={resolveMessageContentText(message.content)}
        />
      </div>
    );
  }
  if (props.item.data.metadata?.source === 'task_lifecycle') {
    return <div className="flex justify-start px-1 sm:px-3">
      <TaskLifecycleCard metadata={props.item.data.metadata} employeeName={props.agentName} />
    </div>;
  }
  return <ConversationMessageItem {...props} />;
});

const ConversationMessageItem = memo(function ConversationMessageItem({
  deviceId,
  item,
  index: _index,
  session,
  latestAssistantMessage,
  collapsedMessages: _collapsedMessages,
  onToggleMessageCollapsed: _onToggleMessageCollapsed,
  formatTimestamp,
  onToolBadgeClick,
  onAssistantCardClick,
  isSessionActive,
  wasSessionManuallyStopped,
  truncateToOneLine = false,
  compactReasoningDurationMs = null,
  compactReasoningToolCount = null,
  agentName,
  pendingToolApproval,
  approvingToolId,
  compactSpacing = false,
}: MessageItemProps) {
  const message = item.data;
  const resourceScope = {
    employeeId: session.employeeId,
    sessionId: session.id,
    deviceId: deviceId?.trim() || session.sessionContext?.deviceId,
  };
  const cardKind = getChatCardKind(message);
  const author = getMessageAuthor(message);
  const isAgentFollowUp = message.role === 'user' && Boolean(author);
  // A message typed while this chat's task was being handed off is held, then delivered
  // to the receiving chat (or here, if the hand-off is abandoned). Say so quietly.
  const handoffTarget = session.sessionContext?.reassignmentTarget;
  const latestAssistantAt = latestAssistantMessage?.timestamp ? Date.parse(String(latestAssistantMessage.timestamp)) : NaN;
  const handoffCaption = message.role !== 'user' ? null
    : message.metadata?.sourceDetail === 'task_handoff'
      ? handoffTarget
        ? `Forwarded to ${handoffTarget.name || 'the computer now holding this task'}`
        : latestAssistantAt > item.timestamp.getTime() ? null : 'Will send when the hand-off finishes'
      : message.metadata?.sourceDetail === 'task_handoff_forwarded' ? 'Sent during the hand-off' : null;
  const tools = (message.tools || []) as ToolExecutionRecord[];
  const isAssistantMessage = message.role === 'assistant';
  const markdownRequested = message.role === 'user' && message.metadata?.isMarkdown === true;
  const isSystemMessage = message.role === 'system';
  const displayTimestamp = isAssistantMessage
    ? resolveAssistantCardTimestamp(item.timestamp, tools, cardKind === 'thought')
    : item.timestamp;
  const modelLabel = timelineModelLabel(message.metadata, { showReasoningPrefix: false }) ||
    (isAssistantMessage ? timelineModelLabel(tools[tools.length - 1]?.metadata, { showReasoningPrefix: false }) : '');
  const timestampLabel = formatTimestamp(displayTimestamp);
  const timestampDetails = modelLabel ? `${timestampLabel} · ${modelLabel}` : timestampLabel;
  const isLatestAssistant = Boolean(
    isAssistantMessage && isSameAssistantMessage(message, latestAssistantMessage)
  );
  const isCardInteractive = Boolean(cardKind === 'thought' && onAssistantCardClick);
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
    isAssistantMessage || isSystemMessage
      ? compactSpacing
        ? 'flex justify-start px-1'
        : 'flex justify-start px-1 sm:px-3'
      : compactSpacing
        ? 'flex justify-end px-1'
        : 'flex justify-end px-1 sm:px-3';
  const baseBubbleClass = getChatCardBubbleClass(cardKind, isCardInteractive);
  const bubbleClass = [baseBubbleClass, isCardInteractive ? 'cursor-pointer' : '']
    .filter(Boolean)
    .join(' ');

  const knownUser = useAuthenticatedUser();
  const requesterEmail = requesterEmailFromSession(session.sessionContext);
  const labelText = resolveMessageSenderLabel({
        message,
        isAssistantMessage,
        agentName: agentName || session.agentName,
        requesterEmail,
        knownUser,
      });
  // Hovering a person's name shows the account email behind it.
  const senderEmail = useMemo(() => {
    const author = message.metadata?.author as Record<string, unknown> | undefined;
    if (isAssistantMessage || author?.kind !== 'user') return null;
    const isEmail = (value: unknown): value is string =>
      typeof value === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());
    const email = [author.email, author.id].find(isEmail);
    return email ? email.trim() : null;
  }, [isAssistantMessage, message.metadata]);

  const messageMetadata =
    message?.metadata && typeof message.metadata === 'object'
      ? (message.metadata as Record<string, unknown>)
      : undefined;
  const attachments = useMemo(
    () => collectAssistantMessageAttachments(message.attachments, messageMetadata),
    [message.attachments, messageMetadata]
  );
  const isFinalMessage = isAgentOutputCard(cardKind);
  const hasAttachedResponseOnlyFinalization =
    isAssistantMessage &&
    (messageMetadata?.fromRespondToUserTool === true ||
      messageMetadata?.fromRequestClarificationTool === true ||
      tools.some(isResponseOnlySystemExecution));
  const isTodoCompletionCard = cardKind === 'todo-completion';
  const isRespondToUserReply = cardKind === 'reply';
  const isRequestClarificationReply = cardKind === 'clarification';
  const completedTodoProofItems = useMemo(() => {
    // Green completion chrome is reserved for todo cards. A task-complete
    // respond_to_user reply is the final card and must not grow a nested banner.
    if (!isTodoCompletionCard || isRespondToUserReply || truncateToOneLine) return [];
    return resolveCompletedTodoProofItemsFromMetadata(messageMetadata);
  }, [isRespondToUserReply, isTodoCompletionCard, messageMetadata, truncateToOneLine]);
  const needsProofStream = completedTodoProofItems.some(item => item.proofImagePath == null);
  const completionProofStreams = useLiveStreamStore(state =>
    needsProofStream ? state.streams[session.id] : undefined
  );
  const isTodoCompletedOnlyCard =
    isAssistantMessage && completedTodoProofItems.length > 0 && !messageText.trim();
  const resolvedBubbleClass = isTodoCompletedOnlyCard ? 'w-full break-words relative' : bubbleClass;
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
              ((candidate === attachment.url || candidate === attachment.sessionAssetUri) &&
                inlineMessageMediaIdentities.has(getSessionMediaIdentity(candidate))))
          );
        });
      }),
    [attachments, completionProofAssetIdentities, inlineMessageMediaIdentities]
  );
  const isThought = cardKind === 'thought';
  const isActiveThinkingAssistant = Boolean(
    isThought && isLatestAssistant && isSessionActive && !wasSessionManuallyStopped
  );
  const showAssistantThinkingStyle = Boolean(isThought && !isActiveThinkingAssistant);
  const thoughtClampClass = '';
  const assistantMessageTextClass = compactSpacing ? 'text-sm leading-relaxed' : 'text-sm';
  const userMessageTextClass = compactSpacing
    ? 'chat-message-user-text text-sm leading-relaxed'
    : 'chat-message-user-text text-sm';
  const assistantTextBaseClass = !isFinalMessage && showAssistantThinkingStyle
    ? `chat-message-assistant-secondary ${assistantMessageTextClass}`
    : `chat-message-assistant-text ${assistantMessageTextClass}`;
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
    cardKind !== 'thought' &&
    (isFinalMessage ||
      hasAttachedResponseOnlyFinalization ||
      isResponseOnlySystemExecution(pendingResponseOnlyExecution));
  const toolScrollContainerRef = useRef<HTMLDivElement | null>(null);
  const wasToolScrollAtEndRef = useRef(true);
  const lastToolScrollLeftRef = useRef(0);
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
    if (isSystemMessage || truncateToOneLine) {
      return null;
    }
    for (let index = toolPillDisplayTargets.length - 1; index >= 0; index -= 1) {
      const candidate = toolPillDisplayTargets[index];
      if (
        candidate &&
        !isTaskAssignment(candidate) &&
        !isTaskMessage(candidate) &&
        !isWaitPreviewExecution(candidate) &&
        (!isFinalMessage || isPersistentFilePreviewExecution(candidate)) &&
        hasMeaningfulInlineFormattedPreview(candidate)
      ) {
        return candidate;
      }
    }
    // Timeline grouping owns tool-to-thought association. A nearby session tool may
    // belong to another thought or a todo update, so it is not a preview fallback.
    return null;
  }, [isSystemMessage, isFinalMessage, toolPillDisplayTargets, truncateToOneLine]);
  const rawFormattedPreviewToolKey = rawFormattedPreviewTool
    ? resolveToolExecutionKey(rawFormattedPreviewTool, 'formatted-preview')
    : null;
  const previousFormattedPreviewToolRef = useRef<ToolExecutionRecord | null>(rawFormattedPreviewTool);
  const hasWaitPreviewTarget = toolPillDisplayTargets.some(isWaitPreviewExecution);
  const [userPinnedPreview, setUserPinnedPreview] = useState<{
    key: string;
    latestKey: string | null;
  } | null>(null);
  const pinnedPreviewTool =
    userPinnedPreview?.latestKey === rawFormattedPreviewToolKey
      ? toolPillDisplayTargets.find(
          tool =>
            resolveToolExecutionKey(tool, 'formatted-preview') === userPinnedPreview?.key &&
            hasMeaningfulInlineFormattedPreview(tool)
        ) ?? null
      : null;
  const retainPreviousPreview = Boolean(
    !rawFormattedPreviewTool &&
      hasWaitPreviewTarget &&
      previousFormattedPreviewToolRef.current &&
      !isWaitPreviewExecution(previousFormattedPreviewToolRef.current)
  );
  // Live records are derived, never mirrored into state by reference. Timeline
  // reconciliation can replace tool objects without changing their execution key.
  // Reading the current record also keeps same-key streamed results up to date.
  const formattedPreviewTool = retainPreviousPreview
    ? previousFormattedPreviewToolRef.current
    : pinnedPreviewTool ?? rawFormattedPreviewTool;
  useLayoutEffect(() => {
    previousFormattedPreviewToolRef.current = formattedPreviewTool;
  }, [formattedPreviewTool]);
  const hasPinnedPreviewTool = pinnedPreviewTool !== null;
  useEffect(() => {
    if (userPinnedPreview && !retainPreviousPreview && !hasPinnedPreviewTool) {
      setUserPinnedPreview(null);
    }
  }, [hasPinnedPreviewTool, retainPreviousPreview, userPinnedPreview]);

  const showToolPreviewInTimeline = useCallback(
    (tool: ToolExecutionRecord) => {
      if (isWaitPreviewExecution(tool) || !hasMeaningfulInlineFormattedPreview(tool)) {
        return;
      }
      setUserPinnedPreview({
        key: resolveToolExecutionKey(tool, 'formatted-preview'),
        latestKey: rawFormattedPreviewToolKey,
      });
    },
    [rawFormattedPreviewToolKey]
  );

  useEffect(() => {
    const container = toolScrollContainerRef.current;
    if (!container) {
      return;
    }
    const wheelHandler = (event: WheelEvent) => {
      const canScroll = container.scrollWidth > container.clientWidth + 4;
      if (!canScroll) {
        return;
      }
      const delta = getToolPillMouseWheelDelta(event, container.clientWidth);
      if (delta === 0) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      container.scrollLeft += delta;
    };
    container.addEventListener('wheel', wheelHandler, { passive: false });
    return () => {
      container.removeEventListener('wheel', wheelHandler as EventListener);
    };
  }, [toolPillEntries.length]);
  // Follow new tools only while the reader is already at the end. Restore
  // synchronously before paint so a remounted strip never sweeps across old tools.
  useLayoutEffect(() => {
    const container = toolScrollContainerRef.current;
    if (!isAssistantMessage || !container) return;
    const maxScrollLeft = Math.max(0, container.scrollWidth - container.clientWidth);
    container.scrollLeft = wasToolScrollAtEndRef.current
      ? maxScrollLeft
      : Math.min(lastToolScrollLeftRef.current, maxScrollLeft);
    lastToolScrollLeftRef.current = container.scrollLeft;
  }, [isAssistantMessage, pendingToolApproval, toolPillEntries]);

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

  if (
    isThinkingAssistant &&
    compactReasoningDurationMs !== null &&
    assistantMessageKey &&
    onAssistantCardClick
  ) {
    return (
      <div className={containerClass}>
        <div
          className="chat-message-font flex w-full px-1"
          data-chat-card-kind="thought"
          data-compact-reasoning-link
        >
          <button
            type="button"
            title="Open this activity. The duration covers this segment; starting the assistant and waiting for a response can take additional time."
            className="group/worked -ml-1.5 inline-flex max-w-full items-center gap-1.5 rounded-lg px-1.5 py-1 text-xs leading-4 text-neutral-500 transition-colors hover:bg-neutral-500/10 hover:text-neutral-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-sky-500 dark:text-neutral-400 dark:hover:text-neutral-100"
            onClick={() =>
              onAssistantCardClick(assistantMessageKey, message as AssistantChainMessage)
            }
          >
            <ListChecks className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span className="truncate">
              Worked for {formatWorkedDuration(compactReasoningDurationMs)}
              {compactReasoningToolCount
                ? ` · used ${compactReasoningToolCount} ${compactReasoningToolCount === 1 ? 'tool' : 'tools'}`
                : ''}
            </span>
            <ChevronRight
              className="h-3.5 w-3.5 shrink-0 opacity-70 transition-transform group-hover/worked:translate-x-0.5"
              aria-hidden="true"
            />
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className={containerClass}>
      <ChatCard
        kind={cardKind}
        className={`group/message-card ${resolvedBubbleClass}`}
        tabIndex={0}
        data-message-author={author?.id}
        data-agent-follow-up={isAgentFollowUp || undefined}
        data-input-request-card={isRequestClarificationReply || undefined}
        onOpenReasoning={
          assistantMessageKey && onAssistantCardClick
            ? () => onAssistantCardClick(assistantMessageKey, message as AssistantChainMessage)
            : undefined
        }
      >
        <div
          className="relative z-10"
          {...(isTodoCompletedOnlyCard ? { 'data-todo-completed-only-card': true } : {})}
        >
          {isTodoCompletedOnlyCard ? null : (
            <>
              <ChatMessageSender role={message.role} name={labelText} details={timestampDetails}
                title={senderEmail && senderEmail !== labelText ? `${senderEmail} · ${timestampLabel}` : timestampLabel}
                origin={isAgentFollowUp || handoffCaption ? <>
                  {isAgentFollowUp ? <MessageOriginLink message={message} /> : null}
                  {handoffCaption ? <span role="status" data-handoff-message-state=""
                    className="block text-[11px] leading-4 text-neutral-400">{handoffCaption}</span> : null}
                </> : null} />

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
                ) : markdownRequested || (isAssistantMessage && hasMarkdown(messageText) && !isThinkingAssistant) ? (
                  <MarkdownRenderer
                    content={renderedContent}
                    sessionResourceScope={resourceScope}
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
              className={`${isTodoCompletedOnlyCard ? '' : 'mt-3 '}rounded-lg border border-[var(--aglit-line-soft)] bg-[var(--aglit-color-raised)] px-3 py-2 text-xs text-[var(--aglit-color-text)]`}
            >
              <ul className="space-y-1">
                {completedTodoProofItems.map((storedItem, proofIndex) => {
                  const proofExecution = session.toolExecutions?.find(tool => tool.id === storedItem.proofExecutionId);
                  const imagePath = storedItem.proofImagePath ?? resolveTodoProofImagePath(proofExecution, Object.values(completionProofStreams ?? {}));
                  const item = { ...storedItem, proofImagePath: imagePath };
                  const useSourcePreview = !imagePath && proofExecution && hasFormattedView(proofExecution) &&
                    (normalizeToolIdentifier(proofExecution.toolId || proofExecution.toolName || '') === 'p1_terminal' ||
                      proofExecution.toolName === 'mini_computer.local_tool' && proofExecution.arguments?.action === 'terminal_execute');
                  return (
                  <li
                    key={`${item.id}:${proofIndex}`}
                    data-completion-kind={item.kind ?? 'todo'}
                    className="flex items-start gap-2"
                  >
                    <CheckCircle2 size={12} className="mt-0.5 shrink-0 text-emerald-600" />
                    <div className="min-w-0 flex-1">
                      <ExpandableText
                        text={[item.content, item.completionSummary].filter(Boolean).join('\n\n')}
                        title="To-do completion"
                        image={imagePath ? {
                          src: imagePath,
                          alt: 'To-do proof',
                          previewOnly: true,
                          containThumbnail: isManualTodoProofImage(imagePath),
                        } : undefined}
                      >
                      {useSourcePreview ? (
                        <div className="mt-2 min-w-0 overflow-hidden rounded-md border border-[var(--aglit-line-soft)]">
                          <FormattedToolRequestAndResponse execution={proofExecution} showResponse={true} hideStreamPreview={true} />
                        </div>
                      ) : item.proofAssetPath || item.proofImagePath ? (
                        <div className="mt-2 overflow-hidden rounded-md border border-[var(--aglit-line-soft)] bg-[var(--aglit-color-surface)]">
                          {item.proofMimeType?.startsWith('video/') ||
                          /\.(?:mp4|m4v|mov|webm|ogv)(?:[?#]|$)/i.test(
                            item.proofAssetPath || ''
                          ) ? (
                            <ExpandableSecureVideo
                              src={item.proofAssetPath || item.proofImagePath}
                              poster={item.proofImagePath}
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
                                <SecureImage
                                  src={item.proofImagePath}
                                  alt={item.content}
                                  className="h-auto w-full object-contain"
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
                          ) : item.proofImagePath ? (
                            <SecureImage
                              // Keep the scoped asset mounted while remote auth is bootstrapping.
                              // SecureImage subscribes to auth readiness and resolves/retries the
                              // path; resolving here would return undefined once and permanently
                              // omit the image from this completed card.
                              src={item.proofImagePath}
                              alt={item.content}
                              className="h-auto w-full object-contain"
                              loading="lazy"
                            />
                          ) : (
                            <a
                              href={item.proofAssetPath}
                              className="flex items-center gap-2 p-2 text-[11px] text-[var(--aglit-color-text)] hover:bg-[var(--aglit-color-raised)]"
                            >
                              <FileText size={12} className="shrink-0" />
                              <span className="truncate">
                                {item.proofLabel || 'Open proof file'}
                              </span>
                            </a>
                          )}
                        </div>
                      ) : proofExecution && hasFormattedView(proofExecution) ? (
                        <div className="mt-2 min-w-0 overflow-hidden rounded-md border border-[var(--aglit-line-soft)]">
                          <FormattedToolRequestAndResponse execution={proofExecution} showResponse={true} hideStreamPreview={true} />
                        </div>
                      ) : null}
                      </ExpandableText>
                    </div>
                  </li>
                  );
                })}
              </ul>
            </div>
          ) : null}

          <AttachmentList
            session={session}
            scope={resourceScope}
            attachments={visibleAttachments}
            collapseMedia={isRespondToUserReply}
            showImages={message.role === 'user'}
          />

          {(() => {
            if (isResponseOnlyCard && !formattedPreviewTool) {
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
            const renderedPillEntries = isResponseOnlyCard
              ? []
              : [...toolPillEntries, ...(isFinalMessage ? [] : syntheticToolPillEntries)];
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
                {formattedPreviewTool && !isWaitPreviewExecution(formattedPreviewTool) ? (
                  <TimelinePreviewViewport
                    execution={formattedPreviewTool}
                    sessionId={session.id}
                    onOpen={onToolBadgeClick}
                    className="mt-3 max-w-[56rem]"
                  >
                    <TimelineToolTransition
                      execution={formattedPreviewTool}
                      sessionId={session.id}
                    />
                  </TimelinePreviewViewport>
                ) : null}
              </>
            );
          })()}

          {isAssistantMessage && subtasks.length > 0 ? (
            <div className="mt-3 grid min-w-0 gap-2" data-prevent-assistant-dialog>
              {subtasks.map(subtask => (
                <TaskCard
                  key={`${subtask.childEmployeeId}:${subtask.childSessionId}`}
                  task={{
                    id: subtask.taskId,
                    ticketId: subtask.ticketId,
                    name: subtask.title,
                    status: subtask.taskStatus ?? subtask.status,
                    chatTarget: {
                      employeeId: subtask.childEmployeeId,
                      sessionId: subtask.childSessionId,
                      deviceId: subtask.childDeviceId,
                    },
                  }}
                />
              ))}
            </div>
          ) : null}
        </div>
      </ChatCard>
    </div>
  );
});

MessageItem.displayName = 'MessageItem';

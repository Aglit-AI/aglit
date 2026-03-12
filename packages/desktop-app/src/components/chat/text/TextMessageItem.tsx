/* eslint-disable max-lines */
import React, { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef } from 'react';

import type {
  SessionConversation,
  SessionMessageAttachment,
  SessionPausedAction,
  ToolExecutionRecord,
} from '@aglit-ai/types';
import { deriveToolIcon } from '@aglit-ai/types';
import { Bot, Loader2, MessageCircle, Paperclip, User } from 'lucide-react';

import { openExternalUrl } from '../../../utils/externalLinks';
import { SESSION_ASSET_SCHEME, resolveSessionAssetSrc } from '../../../utils/sessionAssetUtils';
import MarkdownRenderer from '../../MarkdownRenderer';
import { SecureImage } from '../../shared/SecureMedia';
import { stripPastedTags } from '../PastedContentInput';
import { resolveCoreToolPillGlyph } from '../shared/ToolPillGlyph';
import { ToolPillIcon } from '../shared/ToolPillIcon';
import { normalizeToolIdentifier, resolveToolExecutionKey } from '../toolIdentifiers';
import {
  doesExecutionMatchPendingApproval,
  resolveToolAppIcon,
  resolveToolDisplayName,
  resolveToolOperationLabel,
} from '../utils/toolDisplay';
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
  const candidateTs = toTimestampValue(candidate.timestamp);
  const latestTs = toTimestampValue(latest.timestamp);
  if (candidateTs !== null && latestTs !== null) return candidateTs === latestTs;
  const candidateId = candidate.toolUseId || (candidate as any).id || null;
  const latestId = (latest as any).toolUseId || (latest as any).id || null;
  if (candidateId && latestId && candidateId === latestId) return true;
  if (typeof candidate.content === 'string' && typeof latest.content === 'string') {
    return candidate.content === latest.content;
  }
  return false;
};

const isChatSendMessageTool = (tool: ToolExecutionRecord | null | undefined): boolean => {
  if (!tool) {
    return false;
  }
  const normalizedToolId = normalizeToolIdentifier(tool.toolId || tool.toolName || '');
  if (normalizedToolId !== 'p1_chat') {
    return false;
  }
  const toolArgs =
    tool.arguments && typeof tool.arguments === 'object'
      ? (tool.arguments as Record<string, unknown>)
      : null;
  const metadata =
    tool.metadata && typeof tool.metadata === 'object'
      ? (tool.metadata as Record<string, unknown>)
      : null;
  const action =
    typeof toolArgs?.action === 'string'
      ? toolArgs.action.trim().toLowerCase()
      : typeof metadata?.action === 'string'
        ? metadata.action.trim().toLowerCase()
        : '';
  return action === 'send_message' || action === 'send_messages';
};

const resolveToolAction = (tool: ToolExecutionRecord): string => {
  const toolArgs =
    tool.arguments && typeof tool.arguments === 'object'
      ? (tool.arguments as Record<string, unknown>)
      : null;
  const metadata =
    tool.metadata && typeof tool.metadata === 'object'
      ? (tool.metadata as Record<string, unknown>)
      : null;
  const action =
    typeof toolArgs?.action === 'string'
      ? toolArgs.action.trim().toLowerCase()
      : typeof metadata?.action === 'string'
        ? metadata.action.trim().toLowerCase()
        : '';
  return action;
};

const shouldHideToolPill = (tool: ToolExecutionRecord | null | undefined): boolean => {
  if (!tool) {
    return false;
  }
  const normalizedToolId = normalizeToolIdentifier(tool.toolId || tool.toolName || '');
  const action = resolveToolAction(tool);
  if (normalizedToolId === 'p1_avatar' && action === 'speak') {
    return true;
  }
  if (normalizedToolId === 'p1_system' || normalizedToolId.startsWith('p1_system_')) {
    const suffixAction = normalizedToolId.startsWith('p1_system_')
      ? normalizedToolId.slice('p1_system_'.length)
      : '';
    const effectiveAction = action || suffixAction;
    return (
      effectiveAction === 'respond_to_user' ||
      effectiveAction === 'request_clarification' ||
      effectiveAction === 'speak'
    );
  }
  return false;
};

const formatAttachmentUrl = (
  session: SessionConversation,
  attachment: SessionMessageAttachment
): string | undefined => {
  if (attachment.localUri) return attachment.localUri;
  const relative =
    typeof attachment.relativePath === 'string' && attachment.relativePath.trim().length > 0
      ? attachment.relativePath
          .trim()
          .replace(/^\.\/+/, '')
          .replace(/^\/+/, '')
      : undefined;
  const sessionScopedUri =
    relative && relative.length > 0
      ? `${SESSION_ASSET_SCHEME}agents/${session.agentId}/sessions/${session.id}/${relative}`
      : undefined;
  const candidates = [
    attachment.sessionAssetUri,
    sessionScopedUri,
    relative?.startsWith('/') ? relative : undefined,
  ];
  return resolveSessionAssetSrc(candidates);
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

const isImageAttachment = (attachment: SessionMessageAttachment): boolean => {
  if (
    typeof attachment.mimeType === 'string' &&
    attachment.mimeType.toLowerCase().startsWith('image/')
  ) {
    return true;
  }
  const basename =
    getAttachmentBasename(attachment.name) ??
    getAttachmentBasename(attachment.relativePath) ??
    getAttachmentBasename(attachment.localUri) ??
    getAttachmentBasename(attachment.sessionAssetUri);
  if (!basename) {
    return false;
  }
  const extension = basename.split('.').pop()?.toLowerCase() ?? '';
  return IMAGE_ATTACHMENT_EXTENSIONS.has(extension);
};

const resolveAttachmentDisplayName = (
  attachment: SessionMessageAttachment,
  attachmentIdx: number
): string => {
  const candidateNames = [
    attachment.name,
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
      <div className="flex items-center gap-1.5 overflow-x-auto scrollbar-thin scrollbar-thumb-slate-700/40 scrollbar-track-transparent">
        {attachments.map((attachment, attachmentIdx) => {
          const href = formatAttachmentUrl(session, attachment);
          const displayName = resolveAttachmentDisplayName(attachment, attachmentIdx);
          const sizeLabel = formatAttachmentSize(attachment.size);
          const metaLabel = [sizeLabel, attachment.mimeType].filter(Boolean).join(' · ');
          const imageAttachment = isImageAttachment(attachment);
          const pillClass = [
            'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs transition-colors shrink-0',
            href
              ? 'border-slate-600/60 bg-slate-900/50 text-slate-200 hover:border-sky-500/60 hover:text-sky-100'
              : 'border-slate-700/70 bg-slate-800/50 text-slate-400 cursor-not-allowed',
          ].join(' ');
          const imageCardClass = [
            'inline-flex items-center gap-2 rounded-2xl border p-1.5 text-xs transition-colors shrink-0',
            href
              ? 'border-slate-600/60 bg-slate-900/50 text-slate-200 hover:border-sky-500/60 hover:text-sky-100'
              : 'border-slate-700/70 bg-slate-800/50 text-slate-400 cursor-not-allowed',
          ].join(' ');
          const commonContent = imageAttachment ? (
            <>
              <div className="h-14 w-14 overflow-hidden rounded-xl border border-slate-700/60 bg-slate-950/70">
                {href ? (
                  <SecureImage
                    src={href}
                    alt={displayName}
                    className="h-full w-full object-cover"
                    loading="lazy"
                    decoding="async"
                  />
                ) : (
                  <div className="flex h-full w-full items-center justify-center text-[10px] text-slate-500">
                    IMG
                  </div>
                )}
              </div>
              <div className="flex min-w-0 flex-col pr-1 text-left">
                <span className="max-w-[10rem] truncate font-medium">{displayName}</span>
                {metaLabel ? <span className="text-[10px] text-slate-400">{metaLabel}</span> : null}
              </div>
            </>
          ) : (
            <>
              <Paperclip size={11} className="text-slate-400" />
              <span className="font-medium">
                {displayName.length > 24 ? `${displayName.slice(0, 21)}…` : displayName}
              </span>
              {metaLabel ? <span className="text-[10px] text-slate-400">{metaLabel}</span> : null}
            </>
          );
          const key = attachment.sessionAssetUri ?? attachment.relativePath ?? attachmentIdx;
          if (href) {
            return (
              <a
                key={key}
                href={href}
                rel="noreferrer"
                download
                className={imageAttachment ? imageCardClass : pillClass}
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
            <span
              key={key}
              className={imageAttachment ? imageCardClass : pillClass}
              title={`${displayName} (unavailable)`}
            >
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
  isSessionActive,
  wasSessionManuallyStopped,
  truncateToOneLine = false,
  agentName,
  pendingToolApproval,
  approvingToolId,
  compactSpacing = false,
}: MessageItemProps) {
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
    return buildAssistantMessageKey(message);
  }, [isAssistantMessage, message]);
  const rawMessageText =
    typeof message.content === 'string'
      ? message.content
      : Array.isArray(message.content)
        ? (message.content as any[])
            .filter((item: any) => item && item.type === 'text' && typeof item.text === 'string')
            .map((item: any) => item.text as string)
            .join('\n')
        : '';
  const messageText = stripPastedTags(rawMessageText);

  const attachments: SessionMessageAttachment[] = Array.isArray(message.attachments)
    ? (message.attachments as SessionMessageAttachment[])
    : [];
  const containerClass =
    isAssistantMessage || isSystemMessage
      ? compactSpacing
        ? 'flex justify-start px-1'
        : 'flex justify-start px-1 sm:px-3'
      : compactSpacing
        ? 'flex justify-end px-1'
        : 'flex justify-end px-1 sm:px-3';
  const baseBubbleClass = isAssistantMessage
    ? 'chat-message-font w-full rounded-3xl border border-slate-800/60 bg-slate-900/70 px-4 py-4 break-words relative overflow-hidden transition-shadow'
    : 'chat-message-font w-full max-w-[640px] rounded-3xl border border-sky-500/25 bg-sky-500/10 px-4 py-4 break-words relative overflow-hidden';
  const bubbleClass = [
    baseBubbleClass,
    isCardInteractive
      ? 'cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/70 hover:border-sky-500/60'
      : '',
  ]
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

  const iconNode = isAssistantMessage ? (
    <Bot size={16} className="text-sky-300" />
  ) : isUserMessage ? (
    <User size={16} className="text-sky-200" />
  ) : (
    <MessageCircle size={16} className="text-slate-400" />
  );

  const labelText = isAssistantMessage ? agentName || session.agentName : 'You';

  const messageType = (message as any)?.messageType as 'thought' | 'message' | undefined;
  const messageMetadata =
    message?.metadata && typeof message.metadata === 'object'
      ? (message.metadata as Record<string, unknown>)
      : undefined;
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
      const executionStatus = tool.toolExecutionContext?.status;
      const rawExecuting = (tool as any).metadata?.isExecuting === true;
      return (
        rawExecuting ||
        executionStatus === 'executing' ||
        executionStatus === 'pending' ||
        tool.approvalStatus === 'pending'
      );
    });
  }, [isAssistantMessage, message.tools]);
  const isFinalMessage =
    isAssistantMessage &&
    (messageType === 'message' ||
      metadataMessageType === 'message' ||
      messageMetadata?.fromRespondToUserTool === true);
  const suppressThinkingStyle = isAssistantMessage && isLatestAssistant && hasPendingRespondToUser;
  const isThought = isAssistantMessage && !isFinalMessage && !suppressThinkingStyle;
  const isActiveThinkingAssistant = Boolean(
    isThought && isLatestAssistant && isSessionActive && !wasSessionManuallyStopped
  );
  const showAssistantThinkingStyle = Boolean(isThought && !isActiveThinkingAssistant);
  const thoughtClampClass = isThought ? 'line-clamp-3' : '';
  const assistantMessageTextClass = compactSpacing ? 'text-sm leading-relaxed' : 'text-sm';
  const userMessageTextClass = compactSpacing
    ? 'text-sky-100 text-sm leading-relaxed'
    : 'text-sky-100 text-sm';
  const assistantTextBaseClass = isFinalMessage
    ? `text-white ${assistantMessageTextClass}`
    : showAssistantThinkingStyle
      ? `text-slate-200/85 ${assistantMessageTextClass} italic`
      : `text-slate-100 ${assistantMessageTextClass}`;
  const assistantTextClass = [
    assistantTextBaseClass,
    isActiveThinkingAssistant ? 'assistant-text-glow italic' : '',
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
    const seen = new Set<string>();
    return tools.filter((tool, toolIdx) => {
      if (!tool) {
        return false;
      }
      if (isChatSendMessageTool(tool) || shouldHideToolPill(tool)) {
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
  }, [tools, item.timestamp]);
  const previousToolCountRef = useRef<number>(toolDisplayList.length);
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
  }, [toolDisplayList.length]);
  const hasPendingToolPill = useMemo(() => {
    const hasPendingApproval =
      pendingToolApproval?.status === 'pending' && pendingToolApproval.type === 'tool';
    const hasPendingExecution = toolDisplayList.some(tool => {
      const executionStatus = tool.toolExecutionContext?.status;
      return (
        executionStatus === 'pending' ||
        executionStatus === 'executing' ||
        tool.approvalStatus === 'pending' ||
        doesExecutionMatchPendingApproval(tool, pendingToolApproval)
      );
    });
    return Boolean(hasPendingApproval || hasPendingExecution);
  }, [pendingToolApproval, toolDisplayList]);

  useLayoutEffect(() => {
    if (!isAssistantMessage) {
      previousToolCountRef.current = toolDisplayList.length;
      return;
    }
    const container = toolScrollContainerRef.current;
    if (!container) {
      previousToolCountRef.current = toolDisplayList.length;
      return;
    }
    const hasNewTool = toolDisplayList.length > previousToolCountRef.current;
    if (hasNewTool && wasToolScrollAtEndRef.current) {
      requestAnimationFrame(() => {
        container.scrollTo({ left: container.scrollWidth, behavior: 'smooth' });
      });
    }
    previousToolCountRef.current = toolDisplayList.length;
  }, [isAssistantMessage, toolDisplayList.length]);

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
  }, [hasPendingToolPill, isAssistantMessage, toolDisplayList.length]);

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
            <span className="text-[11px] text-slate-500">{formatTimestamp(message.timestamp)}</span>
          </div>

          <div className="relative break-words">
            {truncateToOneLine ? (
              <div
                className={`overflow-hidden whitespace-nowrap text-clip ${
                  isAssistantMessage ? assistantTruncatedTextClass : userMessageTextClass
                }`}
              >
                {isAssistantMessage && isActiveThinkingAssistant ? (
                  <span className="assistant-text-glow inline-block">{truncatedDisplayText}</span>
                ) : (
                  truncatedDisplayText
                )}
              </div>
            ) : hasMarkdown(messageText) && !isThinkingAssistant ? (
              <MarkdownRenderer
                content={renderedContent}
                className={`prose prose-invert prose-xs max-w-none break-words ${thoughtClampClass} ${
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

          <AttachmentList session={session} attachments={attachments} />

          {(() => {
            const hasPendingTool = Boolean(
              pendingToolApproval &&
              pendingToolApproval.status === 'pending' &&
              pendingToolApproval.type === 'tool' &&
              pendingToolApproval.tool
            );
            const existingToolMatchesPending =
              hasPendingTool &&
              toolDisplayList.some(tool =>
                doesExecutionMatchPendingApproval(tool, pendingToolApproval)
              );
            const showSyntheticPill =
              isLatestAssistant && hasPendingTool && !existingToolMatchesPending;
            const showToolsSection = toolDisplayList.length > 0 || showSyntheticPill;

            if (!showToolsSection) {
              return null;
            }

            return (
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
                {toolDisplayList.map((tool, toolIdx) => {
                  const normalizedToolId = String(tool.toolId || tool.toolName || 'unknown_tool');
                  const normalizedExecutionToolId = normalizeToolIdentifier(normalizedToolId);
                  const normalizedPendingToolId = normalizeToolIdentifier(
                    pendingToolApproval?.tool?.resolvedId ?? pendingToolApproval?.tool?.name ?? ''
                  );
                  const isPendingApproval = doesExecutionMatchPendingApproval(
                    tool,
                    pendingToolApproval
                  );
                  const usePendingBrowserContext =
                    normalizedExecutionToolId === 'p1_browser' &&
                    normalizedPendingToolId === 'p1_browser' &&
                    pendingToolApproval?.status === 'pending';
                  const pendingContextForDisplay =
                    isPendingApproval || usePendingBrowserContext ? pendingToolApproval : null;
                  const displayName = String(
                    resolveToolDisplayName(tool, pendingContextForDisplay) || normalizedToolId
                  );
                  const operationLabel = resolveToolOperationLabel(tool);
                  const toolLabel = operationLabel
                    ? `${displayName}: ${operationLabel}`
                    : displayName;
                  const coreToolGlyph = resolveCoreToolPillGlyph(
                    normalizedToolId,
                    'h-3.5 w-3.5 shrink-0 text-white'
                  );
                  const toolIcon = resolveToolAppIcon(tool, pendingContextForDisplay);
                  const isBeingApproved = Boolean(
                    approvingToolId &&
                    (tool.toolUseId === approvingToolId || tool.id === approvingToolId)
                  );
                  const executionStatus = tool.toolExecutionContext?.status;
                  const isExecutionPending =
                    executionStatus === 'pending' || executionStatus === 'executing';
                  const isApprovalPending = tool.approvalStatus === 'pending';
                  const showLoadingState =
                    isPendingApproval || isBeingApproved || isExecutionPending || isApprovalPending;
                  const pillClass = showLoadingState
                    ? 'inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-amber-500/60 bg-amber-500/10 px-2.5 py-1 text-xs text-amber-200 transition'
                    : 'inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-slate-600/60 bg-slate-800/60 px-2.5 py-1 text-xs text-slate-200 transition hover:border-sky-500/60 hover:text-sky-100';
                  return (
                    <button
                      key={`${tool.toolUseId || tool.id || normalizedToolId}-${toolIdx}`}
                      onClick={event => {
                        event.stopPropagation();
                        onToolBadgeClick?.(tool);
                      }}
                      onKeyDown={event => {
                        event.stopPropagation();
                      }}
                      className={pillClass}
                    >
                      {coreToolGlyph ? (
                        coreToolGlyph
                      ) : toolIcon ? (
                        <ToolPillIcon src={toolIcon} className="rounded-sm" />
                      ) : null}
                      <span className="font-medium">
                        {toolLabel.length > 32 ? `${toolLabel.slice(0, 29)}…` : toolLabel}
                      </span>
                      {showLoadingState && (
                        <Loader2
                          size={12}
                          className="text-amber-300 animate-spin"
                          aria-hidden="true"
                        />
                      )}
                    </button>
                  );
                })}
                {showSyntheticPill && pendingToolApproval?.tool && (
                  <span className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-amber-500/60 bg-amber-500/10 px-2.5 py-1 text-xs text-amber-200 transition">
                    {(() => {
                      const coreToolGlyph = resolveCoreToolPillGlyph(
                        pendingToolApproval.tool.name,
                        'h-3.5 w-3.5 shrink-0 text-white'
                      );
                      const syntheticExecution = {
                        toolName: pendingToolApproval.tool.name,
                        arguments: pendingToolApproval.tool.arguments,
                      } as ToolExecutionRecord;
                      const syntheticIcon =
                        resolveToolAppIcon(syntheticExecution, pendingToolApproval) ||
                        pendingToolApproval.appIcon ||
                        deriveToolIcon(pendingToolApproval.tool.name);
                      const resolvedDisplayName = resolveToolDisplayName(
                        syntheticExecution,
                        pendingToolApproval
                      );
                      const displayName =
                        resolvedDisplayName ||
                        pendingToolApproval.tool.displayName ||
                        pendingToolApproval.tool.name ||
                        'Tool';
                      const args = pendingToolApproval.tool.arguments;
                      const actionValue =
                        args?.action ?? args?.operation ?? args?.mode ?? args?.command;
                      const actionLabel =
                        typeof actionValue === 'string' && actionValue.trim().length > 0
                          ? actionValue
                              .trim()
                              .replace(/_/g, ' ')
                              .replace(/([a-z])([A-Z])/g, '$1 $2')
                              .split(' ')
                              .map(w => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
                              .join(' ')
                          : null;
                      const fullLabel = actionLabel
                        ? `${displayName}: ${actionLabel}`
                        : displayName;
                      const truncatedLabel =
                        fullLabel.length > 32 ? `${fullLabel.slice(0, 29)}…` : fullLabel;
                      return (
                        <>
                          {coreToolGlyph ? (
                            coreToolGlyph
                          ) : syntheticIcon ? (
                            <ToolPillIcon src={syntheticIcon} className="rounded-sm" />
                          ) : null}
                          <span className="font-medium">{truncatedLabel}</span>
                        </>
                      );
                    })()}
                    <Loader2 size={12} className="text-amber-300 animate-spin" aria-hidden="true" />
                  </span>
                )}
              </div>
            );
          })()}
        </div>
      </div>
    </div>
  );
});

MessageItem.displayName = 'MessageItem';

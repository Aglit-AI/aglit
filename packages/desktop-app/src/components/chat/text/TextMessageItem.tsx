import React, { Fragment, memo, useEffect, useMemo, useRef } from 'react';

import type {
  LiveStream,
  SessionConversation,
  SessionMessageAttachment,
  SessionPausedAction,
  ToolExecutionRecord,
} from '@aglit-ai/types';
import { BOT_NAME } from '@aglit-ai/types';
import { MessageCircle, Paperclip, User } from 'lucide-react';

import { stripPastedTags } from '../PastedContentInput';
import {
  buildAssistantMessageKey,
  decodeCodexMarkersForPlainText,
  isSameAssistantMessage,
  stripCodexBoldWrapper,
} from './textMessageUtils';
import MarkdownRenderer from '../../MarkdownRenderer';
import { SecureImage } from '../../shared/SecureMedia';
import { resolveToolExecutionKey } from '../toolIdentifiers';
import { flattenStructuredData } from '../utils/flattenStructuredData';
import { resolveToolDisplayName } from '../utils/toolDisplay';
import { formatAttachmentSize, formatAttachmentUrl, hasMarkdown, hasRenderableContent } from './textTimelineUtils';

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
  pendingToolApproval?: SessionPausedAction | null;
  onOpenApprovalDialog?: () => void;
  onAssistantCardClick?: (messageKey: string, message: AssistantChainMessage) => void;
  isSessionActive: boolean;
  wasSessionManuallyStopped: boolean;
  truncateToOneLine?: boolean;
  liveStreams: LiveStream[];
  resolveStreamById?: (streamId: string) => LiveStream | null;
  agentName?: string | null;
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
          const displayName = attachment.name || `Attachment ${attachmentIdx + 1}`;
          const sizeLabel = formatAttachmentSize(attachment.size);
          const metaLabel = [sizeLabel, attachment.mimeType].filter(Boolean).join(' · ');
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
              {metaLabel ? <span className="text-[10px] text-slate-400">{metaLabel}</span> : null}
            </>
          );
          const key = attachment.sessionAssetUri ?? attachment.relativePath ?? attachmentIdx;
          if (href) {
            return (
              <a
                key={key}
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
  pendingToolApproval,
  onOpenApprovalDialog,
  onAssistantCardClick,
  isSessionActive,
  wasSessionManuallyStopped,
  truncateToOneLine = false,
  liveStreams,
  resolveStreamById,
  agentName,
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
        ? message.content
            .filter(item => item && (item as any).type === 'text' && typeof (item as any).text === 'string')
            .map(item => (item as any).text as string)
            .join('\n')
        : '';
  const messageText = stripPastedTags(rawMessageText);

  const attachments: SessionMessageAttachment[] = Array.isArray(message.attachments)
    ? (message.attachments as SessionMessageAttachment[])
    : [];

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

  const handleAssistantKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (!isCardInteractive) {
      return;
    }
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      handleAssistantClick();
    }
  };

  const iconNode = isAssistantMessage ? (
    BOT_NAME ? (
      <span className="text-[10px] font-semibold uppercase tracking-[0.2em] text-sky-300">
        {BOT_NAME}
      </span>
    ) : (
      <MessageCircle size={16} className="text-sky-300" />
    )
  ) : isUserMessage ? (
    <User size={16} className="text-sky-200" />
  ) : (
    <MessageCircle size={16} className="text-slate-400" />
  );

  const labelText = isAssistantMessage ? agentName || session.agentName : 'You';

  const messageType = (message as any)?.messageType as 'thought' | 'message' | undefined;
  const isThought = isAssistantMessage && messageType !== 'message';
  const isFinalMessage = isAssistantMessage && messageType === 'message';

  const shouldGlow = Boolean(isThought && isLatestAssistant && isSessionActive && !isFinalMessage);
  const showAssistantThinkingStyle =
    isThought &&
    !isFinalMessage &&
    (wasSessionManuallyStopped || (isSessionActive && !isLatestAssistant) || (!isSessionActive && !shouldGlow));

  const assistantTextBaseClass = isFinalMessage
    ? 'text-white text-sm'
    : showAssistantThinkingStyle
      ? 'text-slate-200/85 text-sm italic'
      : 'text-slate-100 text-sm';
  const assistantTextClass = [assistantTextBaseClass, shouldGlow ? 'assistant-text-glow italic' : '']
    .filter(Boolean)
    .join(' ');
  const assistantTruncatedTextClass = assistantTextBaseClass;
  const isThinkingAssistant = isAssistantMessage && (shouldGlow || showAssistantThinkingStyle);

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

  useEffect(() => {
    if (!isAssistantMessage) {
      previousToolCountRef.current = toolDisplayList.length;
      return;
    }
    if (toolDisplayList.length > previousToolCountRef.current) {
      const container = toolScrollContainerRef.current;
      if (container) {
        container.scrollTo({ left: container.scrollWidth, behavior: 'smooth' });
      }
    }
    previousToolCountRef.current = toolDisplayList.length;
  }, [isAssistantMessage, toolDisplayList.length]);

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
          </div>

          <AttachmentList session={session} attachments={attachments} />

          {toolDisplayList.length > 0 && (
            <div
              ref={toolScrollContainerRef}
              className="mt-3 flex items-center gap-2 overflow-x-auto scrollbar-thin scrollbar-thumb-slate-700/40 scrollbar-track-transparent"
            >
              {toolDisplayList.map((tool, toolIdx) => {
                const normalizedToolId = tool.toolId || tool.toolName || 'unknown_tool';
                const toolReason = resolveToolDisplayName(tool) || normalizedToolId;
                return (
                  <button
                    key={`${tool.toolUseId || tool.id || normalizedToolId}-${toolIdx}`}
                    onClick={() => onToolBadgeClick?.(tool)}
                    className="inline-flex items-center gap-1.5 rounded-full border border-slate-600/60 bg-slate-800/60 px-2.5 py-1 text-xs text-slate-200 transition hover:border-sky-500/60 hover:text-sky-100"
                  >
                    <span className="font-medium">
                      {toolReason.length > 28 ? `${toolReason.slice(0, 25)}…` : toolReason}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
});

MessageItem.displayName = 'MessageItem';


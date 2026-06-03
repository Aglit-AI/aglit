import { resolveSessionAssetSrc } from '@/components/shared/SecureMedia';

import { type Ref, memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type {
  LiveStream,
  SessionConversation,
  SessionPausedAction,
  ToolAnnotation,
  ToolExecutionRecord,
} from '@aglit-ai/types';

import { useLiveStreamStore } from '../../stores/liveStreamStore';
import { resolveToolPresentationModel } from '../../stores/toolPresentationStore';
import MarkdownRenderer from '../MarkdownRenderer';
import { AssistantReasoningToolRow, type ToolSegment } from './AssistantReasoningToolRow';
import { stripPastedTags } from './PastedContentInput';
import { doesExecutionMatchPendingApproval } from './shared/toolPresentationModel';
import { normalizeToolIdentifier, resolveToolExecutionKey } from './toolIdentifiers';
import { computeClickOverlay, resolveToolPreviewFrame } from './utils/toolPreview';
import { resolveToolReason } from './utils/toolReason';

const MAX_ANNOTATION_OFFSET_MS = 5000;

const findAnnotationForTimestamp = (
  stream: LiveStream | null,
  targetTimestamp: number | null
): ToolAnnotation | null => {
  if (!stream || !Array.isArray(stream.annotations) || targetTimestamp == null) {
    return null;
  }
  let closest: ToolAnnotation | null = null;
  let smallestDiff = Number.POSITIVE_INFINITY;
  for (const annotation of stream.annotations as ToolAnnotation[]) {
    const annotationTimestamp =
      typeof annotation.timestamp === 'number' && Number.isFinite(annotation.timestamp)
        ? annotation.timestamp
        : null;
    if (annotationTimestamp == null) {
      continue;
    }
    const diff = Math.abs(annotationTimestamp - targetTimestamp);
    if (diff < smallestDiff) {
      smallestDiff = diff;
      closest = annotation;
    }
  }
  if (closest && smallestDiff <= MAX_ANNOTATION_OFFSET_MS) {
    return closest;
  }
  return null;
};

type ReasoningMessage = SessionConversation['messages'][number] & {
  tools?: ToolExecutionRecord[];
};

interface AssistantReasoningTimelineProps {
  messages: ReasoningMessage[];
  formatTimestamp: (date: Date) => string;
  scrollRef?: Ref<HTMLDivElement | null>;
  className?: string;
  fallbackToolExecutions?: ToolExecutionRecord[];
  sessionId?: string | null;
  onToolClick?: (tool: ToolExecutionRecord) => void;
  onStreamPreviewClick?: (streamId: string, frameTimestamp?: number | null) => void;
  /** Current pending tool approval */
  pendingToolApproval?: SessionPausedAction | null;
  /** ID of tool currently being approved */
  approvingToolId?: string | null;
}

type MessageSegment = {
  key: string;
  timestamp: Date;
  kind: 'message';
  text: string;
  isFinal: boolean;
};

type TimelineRow = MessageSegment | ToolSegment;

type MessageContentItem = {
  type?: string;
  text?: string;
  json?: unknown;
  value?: unknown;
};

const getMessageText = (message: ReasoningMessage): string => {
  if (typeof message.content === 'string') {
    return stripPastedTags(message.content);
  }
  if (Array.isArray(message.content)) {
    const contentItems = message.content as MessageContentItem[];
    return stripPastedTags(
      contentItems
        .map((contentItem: MessageContentItem) => {
          if (!contentItem || typeof contentItem !== 'object') {
            return '';
          }
          if (contentItem.type === 'text' && typeof contentItem.text === 'string') {
            return contentItem.text;
          }
          if (contentItem.type === 'json') {
            try {
              return JSON.stringify(contentItem.json ?? contentItem.value, null, 2);
            } catch {
              return String(contentItem.json ?? contentItem.value ?? '');
            }
          }
          return '';
        })
        .filter(Boolean)
        .join('\n')
    );
  }
  return '';
};

const buildMessageSignature = (message: ReasoningMessage, index: number): string => {
  const id = typeof message.id === 'string' ? message.id : '';
  const timestamp =
    message.timestamp instanceof Date
      ? message.timestamp.getTime()
      : typeof message.timestamp === 'number'
        ? message.timestamp
        : typeof message.timestamp === 'string'
          ? message.timestamp
          : '';
  const messageType = (message as any)?.messageType ?? '';
  const toolCount = Array.isArray(message.tools) ? message.tools.length : 0;
  const contentSignature = (() => {
    if (typeof message.content === 'string') {
      return message.content;
    }
    try {
      return JSON.stringify(message.content ?? '');
    } catch {
      return String(message.content ?? '');
    }
  })();
  return `${index}-${id}-${timestamp}-${messageType}-${toolCount}-${contentSignature}`;
};

const toTimestampMs = (value: unknown): number | null => {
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

const resolveToolTimelineTimestamp = (tool: ToolExecutionRecord): number => {
  const metadata =
    tool.metadata && typeof tool.metadata === 'object'
      ? (tool.metadata as Record<string, unknown>)
      : null;
  const startedAt =
    toTimestampMs(metadata?.startedAt) ??
    toTimestampMs(metadata?.startTime) ??
    toTimestampMs(metadata?.requestedAt) ??
    toTimestampMs(metadata?.createdAt);
  const completedAt = toTimestampMs(tool.timestamp);
  return completedAt ?? startedAt ?? 0;
};

const isToolHiddenFromConversation = (tool: ToolExecutionRecord | null | undefined): boolean => {
  if (!tool || typeof tool !== 'object') {
    return false;
  }
  if (tool.hiddenFromConversation === true) {
    return true;
  }
  const metadata =
    tool.metadata && typeof tool.metadata === 'object'
      ? (tool.metadata as Record<string, unknown>)
      : null;
  return metadata?.hiddenFromConversation === true || metadata?.hidden_from_conversation === true;
};

const dedupeFallbackTools = (tools: ToolExecutionRecord[]): ToolExecutionRecord[] => {
  const seen = new Set<string>();
  const deduped: ToolExecutionRecord[] = [];
  tools.forEach((tool, index) => {
    const metadata =
      tool.metadata && typeof tool.metadata === 'object'
        ? (tool.metadata as Record<string, unknown>)
        : null;
    if (metadata?.isSyntheticExecuteToolsChild === true) {
      return;
    }
    const key =
      typeof tool.id === 'string' && tool.id.trim().length > 0
        ? `id:${tool.id.trim()}`
        : typeof tool.toolUseId === 'string' && tool.toolUseId.trim().length > 0
          ? `toolUseId:${tool.toolUseId.trim()}`
          : `${tool.toolName ?? 'tool'}:${resolveToolTimelineTimestamp(tool)}:${index}`;
    if (seen.has(key)) {
      return;
    }
    seen.add(key);
    deduped.push(tool);
  });
  return deduped;
};

export const AssistantReasoningTimeline = memo(
  ({
    messages,
    formatTimestamp,
    scrollRef,
    className,
    fallbackToolExecutions = [],
    sessionId = null,
    onToolClick,
    onStreamPreviewClick,
    pendingToolApproval,
    approvingToolId,
  }: AssistantReasoningTimelineProps) => {
    const containerRef = useRef<HTMLDivElement | null>(null);
    const [isAtBottom, setIsAtBottom] = useState(true);
    const didInitialScrollRef = useRef(false);
    const storeSessionStreams = useLiveStreamStore(state =>
      sessionId ? (state.streams[sessionId] ?? null) : null
    );
    const storeLiveStreams = useMemo(
      () => (storeSessionStreams ? Object.values(storeSessionStreams) : []),
      [storeSessionStreams]
    );
    const effectiveLiveStreams = storeLiveStreams;
    const effectiveResolveStreamById = useMemo(() => {
      return (streamId: string): LiveStream | null => {
        const trimmed = streamId.trim();
        if (!trimmed) {
          return null;
        }
        const state = useLiveStreamStore.getState();
        if (sessionId) {
          const sessionMatch = state.streams[sessionId]?.[trimmed];
          if (sessionMatch) {
            return sessionMatch;
          }
        }
        for (const sessionStreams of Object.values(state.streams)) {
          const match = sessionStreams?.[trimmed];
          if (match) {
            return match;
          }
        }
        return null;
      };
    }, [sessionId]);

    const setRefs = useCallback(
      (node: HTMLDivElement | null) => {
        containerRef.current = node;
        if (!scrollRef) {
          return;
        }
        if (typeof scrollRef === 'function') {
          scrollRef(node);
        } else {
          scrollRef.current = node;
        }
      },
      [scrollRef]
    );

    useEffect(() => {
      const node = containerRef.current;
      if (!node) {
        return;
      }

      const handleScroll = () => {
        const threshold = 120;
        const distanceFromBottom = node.scrollHeight - node.scrollTop - node.clientHeight;
        setIsAtBottom(distanceFromBottom <= threshold);
      };

      node.addEventListener('scroll', handleScroll, { passive: true } as EventListenerOptions);

      requestAnimationFrame(() => {
        handleScroll();
      });

      return () => {
        node.removeEventListener('scroll', handleScroll);
      };
    }, []);

    const scrollToBottom = useCallback((behavior: 'auto' | 'smooth' = 'auto') => {
      const node = containerRef.current;
      if (!node) {
        return;
      }
      const targetTop = node.scrollHeight - node.clientHeight;
      if (behavior === 'smooth' && typeof node.scrollTo === 'function') {
        node.scrollTo({ top: Math.max(targetTop, 0), behavior: 'smooth' });
      } else {
        node.scrollTop = Math.max(targetTop, 0);
      }
    }, []);

    const messagesSignature = useMemo(
      () => messages.map((message, index) => buildMessageSignature(message, index)).join('|'),
      [messages]
    );
    const liveStreamsSignature = useMemo(
      () =>
        effectiveLiveStreams
          .map(stream => {
            const frames = Array.isArray(stream.frames) ? stream.frames : [];
            const frameCount = frames.length;
            const annotationCount = Array.isArray(stream.annotations)
              ? stream.annotations.length
              : 0;
            const lastFrame = frameCount > 0 ? frames[frameCount - 1] : null;
            const lastFramePath =
              lastFrame && typeof (lastFrame as { path?: unknown }).path === 'string'
                ? ((lastFrame as { path: string }).path ?? '')
                : '';
            const lastFrameTimestamp =
              lastFrame && typeof lastFrame.timestamp === 'number' ? lastFrame.timestamp : 0;
            const updatedAt = typeof stream.updatedAt === 'number' ? stream.updatedAt : 0;
            const timestamp = typeof stream.timestamp === 'number' ? stream.timestamp : 0;
            const latestAnnotationTimestamp =
              typeof stream.latestAnnotationTimestamp === 'number'
                ? stream.latestAnnotationTimestamp
                : 0;
            return [
              stream.sessionId ?? '',
              stream.streamId ?? '',
              stream.appId ?? '',
              stream.windowId ?? '',
              stream.status ?? '',
              frameCount,
              lastFrameTimestamp,
              lastFramePath,
              annotationCount,
              latestAnnotationTimestamp,
              updatedAt,
              timestamp,
            ].join(':');
          })
          .join('|'),
      [effectiveLiveStreams]
    );

    const liveStreamMap = useMemo(() => {
      const map = new Map<string, LiveStream>();
      for (const stream of effectiveLiveStreams) {
        if (stream?.streamId) {
          map.set(stream.streamId, stream);
        }
      }
      return map;
    }, [effectiveLiveStreams, liveStreamsSignature]);

    const fallbackToolsByMessageIndex = useMemo(() => {
      const byIndex = new Map<number, ToolExecutionRecord[]>();
      if (!messages.length || !fallbackToolExecutions.length) {
        return byIndex;
      }

      const visibleFallbackTools = dedupeFallbackTools(
        fallbackToolExecutions.filter(
          (tool): tool is ToolExecutionRecord =>
            Boolean(tool) && !isToolHiddenFromConversation(tool)
        )
      );
      if (!visibleFallbackTools.length) {
        return byIndex;
      }

      const messageTimestamps = messages.map(
        message => toTimestampMs(message.timestamp) ?? Number.NEGATIVE_INFINITY
      );
      const sortedTools = [...visibleFallbackTools].sort(
        (left, right) => resolveToolTimelineTimestamp(left) - resolveToolTimelineTimestamp(right)
      );

      sortedTools.forEach(tool => {
        const toolTimestamp = resolveToolTimelineTimestamp(tool);
        let matchedIndex = messages.length - 1;
        for (let index = 0; index < messages.length; index += 1) {
          const startMs = index === 0 ? Number.NEGATIVE_INFINITY : messageTimestamps[index];
          const endMs =
            index + 1 < messageTimestamps.length
              ? messageTimestamps[index + 1]
              : Number.POSITIVE_INFINITY;
          if (toolTimestamp >= startMs && toolTimestamp < endMs) {
            matchedIndex = index;
            break;
          }
        }
        const existing = byIndex.get(matchedIndex) ?? [];
        existing.push(tool);
        byIndex.set(matchedIndex, existing);
      });

      return byIndex;
    }, [messagesSignature, fallbackToolExecutions]);

    const resolveStreamCandidate = useCallback(
      (candidate: unknown): LiveStream | null => {
        if (candidate == null) {
          return null;
        }
        const normalized =
          typeof candidate === 'string'
            ? candidate.trim()
            : typeof candidate === 'number' && Number.isFinite(candidate)
              ? String(candidate)
              : null;
        if (!normalized) {
          return null;
        }
        const direct = liveStreamMap.get(normalized);
        if (direct) {
          return direct;
        }
        if (effectiveResolveStreamById) {
          const resolved = effectiveResolveStreamById(normalized);
          if (resolved) {
            return resolved;
          }
        }
        return effectiveLiveStreams.find(stream => stream.streamId === normalized) ?? null;
      },
      [effectiveLiveStreams, effectiveResolveStreamById, liveStreamMap]
    );

    const findStreamByExecutionId = useCallback(
      (executionId?: string | null): LiveStream | null => {
        if (!executionId) {
          return null;
        }
        for (const stream of effectiveLiveStreams) {
          const annotations = stream.annotations as Array<Record<string, unknown>> | undefined;
          if (
            Array.isArray(annotations) &&
            annotations.some(annotation => annotation?.executionId === executionId)
          ) {
            return stream;
          }
        }
        return null;
      },
      [effectiveLiveStreams]
    );

    const rows = useMemo<TimelineRow[]>(() => {
      const flattened: TimelineRow[] = [];
      // Chain already contains only assistant messages from collapseAssistantTimelineItems
      messages.forEach((message, idx) => {
        const timestamp =
          message.timestamp instanceof Date
            ? message.timestamp
            : new Date(message.timestamp ?? Date.now());
        const baseKey = `${message.id ?? `reason-${idx}`}-${timestamp.getTime()}`;
        const messageText = getMessageText(message);
        if (messageText) {
          flattened.push({
            key: `${baseKey}-message`,
            timestamp,
            kind: 'message',
            text: messageText,
            isFinal: (message as any)?.messageType === 'message',
          });
        }

        const explicitTools = Array.isArray(message.tools)
          ? (message.tools as ToolExecutionRecord[]).filter(Boolean)
          : [];
        const fallbackTools = fallbackToolsByMessageIndex.get(idx) ?? [];
        const tools = dedupeFallbackTools(
          [...explicitTools, ...fallbackTools].filter(
            (tool): tool is ToolExecutionRecord =>
              Boolean(tool) && !isToolHiddenFromConversation(tool)
          )
        );

        tools.forEach((tool, toolIndex) => {
          const normalizedToolId = normalizeToolIdentifier(
            ((tool.metadata as Record<string, unknown>)?.resolvedToolId as string) ??
              tool.toolName ??
              ''
          );
          const args =
            tool.arguments && typeof tool.arguments === 'object'
              ? (tool.arguments as Record<string, any>)
              : {};
          const previewMeta = (() => {
            const meta = (tool as Record<string, unknown>)._meta;
            return meta && typeof meta === 'object' ? (meta as Record<string, any>) : undefined;
          })();
          const preview = resolveToolPreviewFrame({
            normalizedToolId,
            args,
            metadata: previewMeta,
            executionId: typeof tool.id === 'string' ? tool.id : null,
            streams: effectiveLiveStreams,
            resolveStreamById: effectiveResolveStreamById,
          });
          const frameTimestamp =
            preview.frame && typeof preview.frame.timestamp === 'number'
              ? preview.frame.timestamp
              : null;
          const frameSrc =
            preview.frame && typeof preview.frame.path === 'string'
              ? (resolveSessionAssetSrc([preview.frame.path]) ?? preview.frame.path)
              : null;
          const overlay =
            preview.frame && normalizedToolId.includes('click')
              ? computeClickOverlay(args, preview.frame)
              : null;
          const toolReason = resolveToolReason(tool);
          const isPendingApprovalMatch = doesExecutionMatchPendingApproval(
            tool,
            pendingToolApproval
          );
          const normalizedExecutionToolId = normalizeToolIdentifier(tool.toolName ?? '');
          const normalizedPendingToolId = normalizeToolIdentifier(
            pendingToolApproval?.tool?.presentation?.resolvedToolId ??
              pendingToolApproval?.tool?.name ??
              ''
          );
          const usePendingBrowserContext =
            normalizedExecutionToolId === 'p1_browser' &&
            normalizedPendingToolId === 'p1_browser' &&
            pendingToolApproval?.status === 'pending';
          const pendingContextForDisplay =
            isPendingApprovalMatch || usePendingBrowserContext
              ? (pendingToolApproval ?? null)
              : null;
          const candidateStream =
            preview.stream ??
            resolveStreamCandidate(preview.streamId) ??
            resolveStreamCandidate(
              previewMeta?.streamId ?? previewMeta?.tabId ?? previewMeta?.windowId
            ) ??
            resolveStreamCandidate(
              (tool.metadata as Record<string, unknown> | undefined)?.tabId ??
                (tool.metadata as Record<string, unknown> | undefined)?.windowId ??
                (tool.metadata as Record<string, unknown> | undefined)?.streamId
            ) ??
            resolveStreamCandidate(args.streamId ?? args.tabId ?? args.windowId) ??
            findStreamByExecutionId(typeof tool.id === 'string' ? tool.id : null);
          const presentation = resolveToolPresentationModel({
            execution: tool,
            pendingApproval: pendingContextForDisplay,
          });
          const fallbackToolDisplayName =
            presentation.displayName || tool.presentation?.displayName || tool.toolName || 'Tool';
          const baseToolDisplayName = fallbackToolDisplayName;
          const operationLabel = presentation.operationLabel;
          const toolDisplayName = operationLabel
            ? `${baseToolDisplayName}: ${operationLabel}`
            : baseToolDisplayName;
          const rowText = toolReason || `Executed ${toolDisplayName}`;
          const reasonKey = resolveToolExecutionKey(tool, `${baseKey}-tool-${toolIndex}`);
          const resolvedStreamId =
            candidateStream?.streamId ??
            preview.streamId ??
            previewMeta?.streamId ??
            (previewMeta?.tabId ? String(previewMeta.tabId) : null) ??
            previewMeta?.windowId ??
            (typeof (tool.metadata as Record<string, unknown> | undefined)?.tabId === 'string'
              ? ((tool.metadata as Record<string, unknown>).tabId as string)
              : null) ??
            (typeof (tool.metadata as Record<string, unknown> | undefined)?.streamId === 'string'
              ? ((tool.metadata as Record<string, unknown>).streamId as string)
              : null) ??
            (typeof (tool.metadata as Record<string, unknown> | undefined)?.windowId === 'string'
              ? ((tool.metadata as Record<string, unknown>).windowId as string)
              : null) ??
            (typeof args.streamId === 'string' ? args.streamId : null) ??
            (typeof args.tabId === 'string' || typeof args.tabId === 'number'
              ? String(args.tabId)
              : null) ??
            (typeof args.windowId === 'string' ? args.windowId : null) ??
            null;
          const derivedFrameTimestamp =
            frameTimestamp ??
            (() => {
              if (!candidateStream?.frames || candidateStream.frames.length === 0) {
                return null;
              }
              const lastFrame = candidateStream.frames[candidateStream.frames.length - 1];
              return typeof lastFrame?.timestamp === 'number' ? lastFrame.timestamp : null;
            })();
          const matchedAnnotation = findAnnotationForTimestamp(
            candidateStream ?? null,
            derivedFrameTimestamp ?? timestamp.getTime()
          );

          // Detect error and timeout states from tool metadata
          const toolMeta = tool.metadata as Record<string, unknown> | undefined;
          const isError = tool.isError === true || toolMeta?.isError === true;
          const timedOut = toolMeta?.timedOut === true;

          flattened.push({
            key: reasonKey,
            timestamp,
            kind: 'tool',
            text: rowText,
            tool,
            toolDisplayName,
            stream: candidateStream ?? null,
            streamId: resolvedStreamId,
            frameTimestamp: derivedFrameTimestamp,
            frameSrc,
            overlay: overlay ?? null,
            streamLabel:
              candidateStream?.windowName ??
              candidateStream?.appName ??
              (typeof preview.metadataLabel === 'string' ? preview.metadataLabel : null) ??
              resolvedStreamId ??
              null,
            streamIcon: preview.streamIcon ?? candidateStream?.appIcon ?? null,
            annotation: matchedAnnotation,
            isError,
            timedOut,
          });
        });
      });

      return flattened.sort((a, b) => {
        const diff = a.timestamp.getTime() - b.timestamp.getTime();
        if (diff !== 0) {
          return diff;
        }
        return a.key.localeCompare(b.key);
      });
    }, [
      messagesSignature,
      liveStreamsSignature,
      fallbackToolsByMessageIndex,
      pendingToolApproval,
      resolveStreamCandidate,
      findStreamByExecutionId,
    ]);
    const containerClassName = className
      ? `max-h-[70vh] overflow-y-auto pr-1 ${className}`
      : 'max-h-[70vh] overflow-y-auto pr-1';

    useEffect(() => {
      if (!rows.length || !containerRef.current) {
        return;
      }

      if (!didInitialScrollRef.current) {
        didInitialScrollRef.current = true;
        const raf = requestAnimationFrame(() => {
          scrollToBottom('auto');
          setIsAtBottom(true);
        });
        return () => cancelAnimationFrame(raf);
      }

      if (!isAtBottom) {
        return;
      }

      const raf = requestAnimationFrame(() => {
        scrollToBottom('auto');
      });

      return () => cancelAnimationFrame(raf);
    }, [rows.length, isAtBottom, scrollToBottom]);

    if (rows.length === 0) {
      return (
        <div ref={setRefs} className={containerClassName}>
          <div className="rounded-[18px] border border-white/10 bg-[linear-gradient(180deg,rgba(15,23,42,0.44),rgba(2,6,23,0.42))] px-6 py-4 text-sm text-slate-200 shadow-[0_18px_42px_-32px_rgba(2,6,23,0.92),inset_0_1px_0_rgba(255,255,255,0.05)] backdrop-blur-[18px]">
            No reasoning steps were captured for this session.
          </div>
        </div>
      );
    }

    return (
      <div ref={setRefs} className={containerClassName}>
        <div className="relative">
          <div className="pointer-events-none absolute bottom-2 left-2 top-2 w-px -translate-x-1/2 bg-sky-300/15" />
          {rows.map(row => {
            const isMessage = row.kind === 'message';
            const isFinalRow = isMessage ? row.isFinal : false;
            const timestampLabel = formatTimestamp(row.timestamp);
            if (isMessage) {
              return (
                <div key={row.key} className="relative pb-6 pl-6 last:pb-2">
                  <span className="pointer-events-none absolute left-2 top-3 -translate-x-1/2 -translate-y-1/2 inline-flex h-4 w-4 items-center justify-center">
                    <span
                      className={`h-2.5 w-2.5 rounded-full border-2 ${
                        isMessage && isFinalRow
                          ? 'border-emerald-400 bg-emerald-300'
                          : 'border-sky-300/80 bg-slate-950/70'
                      }`}
                    />
                  </span>
                  <div className="rounded-[14px] border border-white/10 bg-[linear-gradient(180deg,rgba(15,23,42,0.38),rgba(2,6,23,0.34))] px-3 py-2.5 text-sm text-slate-100 shadow-[inset_0_1px_0_rgba(255,255,255,0.04)] backdrop-blur-[12px]">
                    <div className="flex items-start gap-2">
                      <div className="flex-1 min-w-0">
                        <MarkdownRenderer
                          content={row.text}
                          className="prose prose-invert prose-sm max-w-none"
                          enableBreaks
                        />
                      </div>
                      <span className="shrink-0 text-right text-[8px] text-slate-500 leading-tight">
                        {(() => {
                          // Split into date and time parts, keep time+AM/PM together
                          const clean = timestampLabel.replace(/,/g, '');
                          const parts = clean.split(' ');
                          const timeIdx = parts.findIndex(p => p.includes(':'));
                          if (timeIdx > 0) {
                            const dateParts = parts.slice(0, timeIdx).join(' ');
                            const timeParts = parts.slice(timeIdx).join(' ');
                            return (
                              <>
                                <span className="block">{dateParts}</span>
                                <span className="block">{timeParts}</span>
                              </>
                            );
                          }
                          return clean;
                        })()}
                      </span>
                    </div>
                  </div>
                </div>
              );
            }

            const toolRow = row as ToolSegment;
            return (
              <AssistantReasoningToolRow
                key={row.key}
                row={toolRow}
                timestampLabel={timestampLabel}
                sessionId={sessionId}
                onToolClick={onToolClick}
                onStreamPreviewClick={onStreamPreviewClick}
                pendingToolApproval={pendingToolApproval}
                isApproving={Boolean(approvingToolId && approvingToolId === toolRow.tool?.id)}
              />
            );
          })}
        </div>
      </div>
    );
  }
);

AssistantReasoningTimeline.displayName = 'AssistantReasoningTimeline';

export default AssistantReasoningTimeline;

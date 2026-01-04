import { type Ref, memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';

import type {
  LiveStream,
  SessionConversation,
  ToolAnnotation,
  ToolExecutionRecord,
} from '@aglit-ai/types';
import { WELL_KNOWN_APP_IDS } from '@aglit-ai/types';
import {
  AlertCircle,
  Bot,
  Clock,
  ExternalLink,
  Globe,
  Settings,
  Terminal,
  Wrench,
} from 'lucide-react';

import { resolveSessionAssetSrc } from '../../utils/sessionAssetUtils';
import MarkdownRenderer from '../MarkdownRenderer';
import {
  FormattedToolRequestAndResponse,
  hasFormattedView,
} from './FormattedToolRequestAndResponse';
import { stripPastedTags } from './PastedContentInput';
import { normalizeToolIdentifier, resolveToolExecutionKey } from './toolIdentifiers';
import {
  resolveToolAppIcon,
  resolveToolDisplayName,
  resolveToolOperationLabel,
} from './utils/toolDisplay';
import { computeClickOverlay, resolveToolPreviewFrame } from './utils/toolPreview';
import { resolveToolReason } from './utils/toolReason';

const getSpecialSystemIcon = (toolId: string): React.ReactNode | null => {
  const normalized = toolId.toLowerCase();
  if (!normalized.startsWith('p1_system_')) {
    return null;
  }
  const iconClass = 'h-3.5 w-3.5 text-sky-300';
  if (
    normalized.includes('create_or_update_tool') ||
    normalized.includes('publish_local_agent_tool') ||
    normalized.includes('unpublish_local_agent_tool')
  ) {
    return <Wrench className={iconClass} />;
  }
  if (normalized.includes('browser_profile')) {
    return <Globe className={iconClass} />;
  }
  if (normalized.includes('terminal_profile') || normalized.includes('container_profile')) {
    return <Terminal className={iconClass} />;
  }
  if (normalized.includes('agent')) {
    return <Bot className={iconClass} />;
  }
  // Default settings icon for all other system tools (e.g., finalize, view_live_streams)
  return <Settings className={iconClass} />;
};

const LazyPreview = ({
  children,
  minHeight = 200,
}: {
  children: ReactNode;
  minHeight?: number;
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [isVisible, setIsVisible] = useState(false);

  useEffect(() => {
    if (isVisible) {
      return;
    }
    const node = containerRef.current;
    if (!node || typeof IntersectionObserver === 'undefined') {
      setIsVisible(true);
      return;
    }
    const observer = new IntersectionObserver(
      entries => {
        if (entries.some(entry => entry.isIntersecting)) {
          setIsVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin: '250px 0px 250px 0px' }
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [isVisible]);

  if (isVisible) {
    return <div ref={containerRef}>{children}</div>;
  }

  return (
    <div ref={containerRef} className="w-full" style={{ minHeight }}>
      <div className="h-full w-full rounded-xl border border-slate-800/50 bg-slate-900/40">
        <div className="h-full w-full animate-pulse rounded-xl bg-slate-800/30" />
      </div>
    </div>
  );
};

const LazyPreviewComponent = LazyPreview;
const TERMINAL_APP_ID = WELL_KNOWN_APP_IDS.TERMINAL;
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
  liveStreams: LiveStream[];
  resolveStreamById?: (streamId: string) => LiveStream | null;
  onToolClick?: (tool: ToolExecutionRecord) => void;
  onStreamPreviewClick?: (streamId: string, frameTimestamp?: number | null) => void;
}

type MessageSegment = {
  key: string;
  timestamp: Date;
  kind: 'message';
  text: string;
  isFinal: boolean;
};

type ToolSegment = {
  key: string;
  timestamp: Date;
  kind: 'tool';
  text: string;
  tool: ToolExecutionRecord;
  toolDisplayName: string;
  stream: LiveStream | null;
  streamId: string | null;
  frameTimestamp: number | null;
  frameSrc: string | null;
  overlay: { xPercent: number; yPercent: number } | null;
  streamLabel: string | null;
  streamIcon: string | null;
  annotation: ToolAnnotation | null;
  isError: boolean;
  timedOut: boolean;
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

export const AssistantReasoningTimeline = memo(
  ({
    messages,
    formatTimestamp,
    scrollRef,
    className,
    liveStreams,
    resolveStreamById,
    onToolClick,
    onStreamPreviewClick,
  }: AssistantReasoningTimelineProps) => {
    const containerRef = useRef<HTMLDivElement | null>(null);
    const [isAtBottom, setIsAtBottom] = useState(true);
    const didInitialScrollRef = useRef(false);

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
        liveStreams
          .map(stream => {
            const frameCount = Array.isArray(stream.frames) ? stream.frames.length : 0;
            const annotationCount = Array.isArray(stream.annotations)
              ? stream.annotations.length
              : 0;
            return `${stream.streamId ?? ''}:${frameCount}:${annotationCount}`;
          })
          .join('|'),
      [liveStreams]
    );

    const liveStreamMap = useMemo(() => {
      const map = new Map<string, LiveStream>();
      for (const stream of liveStreams) {
        if (stream?.streamId) {
          map.set(stream.streamId, stream);
        }
      }
      return map;
    }, [liveStreamsSignature]);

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
        if (resolveStreamById) {
          const resolved = resolveStreamById(normalized);
          if (resolved) {
            return resolved;
          }
        }
        return liveStreams.find(stream => stream.streamId === normalized) ?? null;
      },
      [liveStreamMap, resolveStreamById, liveStreams]
    );

    const findStreamByExecutionId = useCallback(
      (executionId?: string | null): LiveStream | null => {
        if (!executionId) {
          return null;
        }
        for (const stream of liveStreams) {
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
      [liveStreams]
    );

    const rows = useMemo<TimelineRow[]>(() => {
      const flattened: TimelineRow[] = [];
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

        const tools = Array.isArray(message.tools)
          ? (message.tools as ToolExecutionRecord[]).filter(Boolean)
          : [];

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
            streams: liveStreams,
            resolveStreamById,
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
          const baseToolDisplayName =
            resolveToolDisplayName(tool) || tool.displayName || tool.toolName || 'Tool';
          const operationLabel = resolveToolOperationLabel(tool);
          const toolDisplayName = operationLabel
            ? `${baseToolDisplayName}: ${operationLabel}`
            : baseToolDisplayName;
          const rowText = toolReason || `Executed ${toolDisplayName}`;
          const reasonKey = resolveToolExecutionKey(tool, `${baseKey}-tool-${toolIndex}`);

          const candidateStream =
            preview.stream ??
            resolveStreamCandidate(preview.streamId) ??
            resolveStreamCandidate(previewMeta?.streamId ?? previewMeta?.windowId) ??
            resolveStreamCandidate(
              (tool.metadata as Record<string, unknown> | undefined)?.windowId ??
                (tool.metadata as Record<string, unknown> | undefined)?.streamId
            ) ??
            resolveStreamCandidate(args.streamId ?? args.windowId) ??
            findStreamByExecutionId(typeof tool.id === 'string' ? tool.id : null);
          const resolvedStreamId =
            candidateStream?.streamId ??
            preview.streamId ??
            previewMeta?.streamId ??
            previewMeta?.windowId ??
            (typeof (tool.metadata as Record<string, unknown> | undefined)?.streamId === 'string'
              ? ((tool.metadata as Record<string, unknown>).streamId as string)
              : null) ??
            (typeof (tool.metadata as Record<string, unknown> | undefined)?.windowId === 'string'
              ? ((tool.metadata as Record<string, unknown>).windowId as string)
              : null) ??
            (typeof args.streamId === 'string' ? args.streamId : null) ??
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
              preview.metadataLabel ??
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
    }, [messagesSignature, liveStreamsSignature, resolveStreamCandidate, findStreamByExecutionId]);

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
          <div className="rounded-xl border border-slate-800/60 bg-slate-900/60 px-6 py-4 text-sm text-slate-300">
            No reasoning steps were captured for this session.
          </div>
        </div>
      );
    }

    return (
      <div ref={setRefs} className={containerClassName}>
        <div className="relative pl-4 sm:pl-5">
          {rows.map(row => {
            const isMessage = row.kind === 'message';
            const isFinalRow = isMessage ? row.isFinal : false;
            const timestampLabel = formatTimestamp(row.timestamp);
            if (isMessage) {
              return (
                <div key={row.key} className="relative pb-6 last:pb-2 pl-1 sm:pl-1.5">
                  <span className="pointer-events-none absolute left-0 top-3 -translate-y-1/2 inline-flex h-4 w-4 items-center justify-center">
                    <span
                      className={`h-2.5 w-2.5 rounded-full border-2 ${
                        isMessage && isFinalRow
                          ? 'border-emerald-400 bg-emerald-300'
                          : 'border-sky-400 bg-slate-900'
                      }`}
                    />
                  </span>
                  <div className="ml-6 flex flex-col gap-3 text-[13px] sm:text-sm text-slate-100">
                    <div className="flex items-start gap-3">
                      <div className="basis-3/4 min-w-0">
                        <MarkdownRenderer
                          content={row.text}
                          className="prose prose-invert prose-sm max-w-none"
                          enableBreaks
                        />
                      </div>
                      <span className="basis-1/4 text-right text-xs text-slate-500 whitespace-nowrap">
                        {timestampLabel}
                      </span>
                    </div>
                  </div>
                </div>
              );
            }

            const toolRow = row as ToolSegment;
            const interactive = typeof onToolClick === 'function';
            const truncatedDisplayName =
              toolRow.toolDisplayName.length > 26
                ? `${toolRow.toolDisplayName.slice(0, 23)}…`
                : toolRow.toolDisplayName;
            const toolName =
              typeof toolRow.tool?.toolName === 'string' ? toolRow.tool.toolName : '';
            const specialSystemIcon = toolName ? getSpecialSystemIcon(toolName) : null;
            const toolIcon = specialSystemIcon
              ? null
              : resolveToolAppIcon(toolRow.tool) ||
                toolRow.streamIcon ||
                toolRow.stream?.appIcon ||
                null;

            // Determine pill styling based on error/timeout state
            const getPillStyleClass = (): string => {
              if (toolRow.isError) {
                return 'border-red-500/60 bg-red-500/10 text-red-200';
              }
              if (toolRow.timedOut) {
                return 'border-amber-500/60 bg-amber-500/10 text-amber-200';
              }
              if (interactive) {
                return 'border-slate-600/60 bg-slate-800/60 text-slate-200 hover:border-sky-500/60 hover:bg-slate-700/60 hover:text-sky-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/70 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-900';
              }
              return 'border-slate-700/60 bg-slate-900/50 text-slate-300';
            };
            const pillClass = [
              'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs transition-colors shrink-0',
              getPillStyleClass(),
            ].join(' ');

            // Status icon for error/timeout states
            const statusIcon = toolRow.isError ? (
              <AlertCircle size={12} className="text-red-300" aria-hidden="true" />
            ) : toolRow.timedOut ? (
              <Clock size={12} className="text-amber-300" aria-hidden="true" />
            ) : null;

            const pillContent = (
              <>
                {specialSystemIcon ? (
                  specialSystemIcon
                ) : toolIcon ? (
                  <img
                    src={toolIcon}
                    alt=""
                    className="h-3.5 w-3.5 rounded-[3px] object-contain"
                    loading="lazy"
                  />
                ) : (
                  <Wrench size={12} className="text-slate-400" aria-hidden="true" />
                )}
                <span className="font-medium">{truncatedDisplayName}</span>
                {statusIcon}
              </>
            );
            const handleToolClick = () => {
              if (interactive) {
                onToolClick?.(toolRow.tool);
              }
            };
            const canOpenStream = Boolean(toolRow.streamId && onStreamPreviewClick);
            const hasFormatted = hasFormattedView(toolRow.tool);
            const previewMinHeight = toolRow.stream?.appId === TERMINAL_APP_ID ? 240 : 200;

            // Show FormattedToolRequestAndResponse for the tool's response
            const previewNode = hasFormatted ? (
              <LazyPreviewComponent minHeight={previewMinHeight}>
                <div className="w-full rounded-xl border border-slate-700/60 bg-slate-950/60 p-3">
                  <FormattedToolRequestAndResponse
                    execution={toolRow.tool}
                    showResponse={true}
                    liveStreams={liveStreams}
                    resolveStreamById={resolveStreamById}
                  />
                  {canOpenStream && (
                    <div className="mt-2 pt-2 border-t border-slate-700/40">
                      <button
                        type="button"
                        onClick={e => {
                          e.stopPropagation();
                          onStreamPreviewClick?.(toolRow.streamId!, toolRow.frameTimestamp);
                        }}
                        className="flex items-center gap-1.5 text-xs text-sky-400 hover:text-sky-300 transition-colors"
                      >
                        <ExternalLink size={12} />
                        View live stream
                      </button>
                    </div>
                  )}
                </div>
              </LazyPreviewComponent>
            ) : canOpenStream ? (
              <LazyPreviewComponent minHeight={previewMinHeight}>
                <div className="w-full rounded-xl border border-slate-700/60 bg-slate-950/60 p-3">
                  <div className="text-xs text-slate-400 text-center py-2">
                    {toolRow.toolDisplayName}
                  </div>
                  <div className="mt-2 pt-2 border-t border-slate-700/40">
                    <button
                      type="button"
                      onClick={e => {
                        e.stopPropagation();
                        onStreamPreviewClick?.(toolRow.streamId!, toolRow.frameTimestamp);
                      }}
                      className="flex items-center gap-1.5 text-xs text-sky-400 hover:text-sky-300 transition-colors"
                    >
                      <ExternalLink size={12} />
                      View live stream
                    </button>
                  </div>
                </div>
              </LazyPreviewComponent>
            ) : null;

            // Timeline dot color based on tool state
            const dotColorClass = toolRow.isError
              ? 'border-red-400 bg-red-400/20'
              : toolRow.timedOut
                ? 'border-amber-400 bg-amber-400/20'
                : 'border-sky-400 bg-slate-900';

            return (
              <div key={row.key} className="relative pb-6 last:pb-2 pl-1 sm:pl-1.5">
                <span className="pointer-events-none absolute left-0 top-3 -translate-y-1/2 inline-flex h-4 w-4 items-center justify-center">
                  <span className={`h-2.5 w-2.5 rounded-full border-2 ${dotColorClass}`} />
                </span>
                <div className="ml-6 flex flex-col gap-2 text-sm text-slate-300">
                  {/* Reasoning text row with timestamp */}
                  <div className="flex items-start gap-3">
                    <p className="flex-1 min-w-0 text-sm text-slate-100 leading-relaxed">
                      {toolRow.text}
                    </p>
                    <span className="shrink-0 text-right text-xs text-slate-500 whitespace-nowrap">
                      {timestampLabel}
                    </span>
                  </div>
                  {/* Tool pill row - below timestamp */}
                  <div className="flex items-center">
                    {interactive ? (
                      <button type="button" onClick={handleToolClick} className={pillClass}>
                        {pillContent}
                      </button>
                    ) : (
                      <span className={pillClass}>{pillContent}</span>
                    )}
                  </div>
                  {previewNode}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    );
  }
);

AssistantReasoningTimeline.displayName = 'AssistantReasoningTimeline';

export default AssistantReasoningTimeline;

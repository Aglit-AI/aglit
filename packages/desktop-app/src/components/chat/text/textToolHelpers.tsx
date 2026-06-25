import React, { Fragment } from 'react';

import type { LiveStream, SessionPausedAction, ToolExecutionRecord } from '@aglit-ai/types';
import { deriveStreamTitle } from '@aglit-ai/types';

import {
  computeNormalizedAnnotationBox,
  extractAnnotationMetadata,
} from '../../../utils/annotationMetadata';
import { openExternalUrl } from '../../../utils/externalLinks';
import MarkdownRenderer from '../../MarkdownRenderer';
import { SecureImage } from '../../shared/SecureMedia';
import { Model3DPreview } from '../tools/response/file/Model3DPreview';
import { canonicalizeToolIdentifier, normalizeToolIdentifier } from '../toolIdentifiers';
import { resolveToolPreviewFrame } from '../utils/toolPreview';
import {
  formatToolReasonText,
  resolvePendingToolReason,
  resolveToolReason,
} from '../utils/toolReason';

export type RenderToolContentBlocks = (
  content: any[],
  fallbackText: string | null
) => React.ReactNode;
export type GetToolResultText = (raw: any) => string | null;
export type GetToolResultContentItems = (raw: any) => any[];
export type GetToolExpandedPlainText = (
  items: any[],
  preview: string | null,
  raw: any
) => string | null;
export type GetToolResultImages = (
  contentItems: any[],
  basePath: string | null,
  resolveStreamById?: (id: string) => LiveStream | null
) => Array<{ src: string; alt: string } | null>;
export type GetToolResultAnnotation = (contentItems: any[]) => any | null;

const IMAGE_EXTENSIONS = new Set(['apng', 'avif', 'gif', 'jpeg', 'jpg', 'png', 'svg', 'webp']);
const MODEL_3D_EXTENSIONS = new Set(['fbx', 'glb', 'gltf', 'stl']);

const getFileExtension = (value: string | null | undefined): string | null => {
  if (!value) return null;
  const clean = value.split('?')[0]?.split('#')[0] ?? value;
  const match = clean.toLowerCase().match(/\.([a-z0-9]+)$/i);
  return match?.[1] ?? null;
};

const pickFilePreviewSource = (item: any): string | null => {
  for (const key of ['url', 'previewPath', 'imagePath', 'sessionAssetUri', 'path', 'filePath']) {
    const value = item?.[key];
    if (typeof value === 'string' && value.trim().length > 0) {
      return value.trim();
    }
  }
  return null;
};

const isImageFileItem = (item: any, source: string): boolean => {
  if (item?.isImage === true) return true;
  const mimeType = typeof item?.mimeType === 'string' ? item.mimeType.toLowerCase() : '';
  if (mimeType.startsWith('image/')) return true;
  const ext = getFileExtension(source);
  return Boolean(ext && IMAGE_EXTENSIONS.has(ext));
};

const is3DModelFileItem = (item: any, source: string): boolean => {
  if (item?.is3DModel === true) return true;
  const mimeType = typeof item?.mimeType === 'string' ? item.mimeType.toLowerCase() : '';
  if (['gltf', 'stl', 'fbx'].some(hint => mimeType.includes(hint))) return true;
  const ext = getFileExtension(source);
  return Boolean(ext && MODEL_3D_EXTENSIONS.has(ext));
};

export const resolveFormattedToolReason = (
  execution: ToolExecutionRecord,
  pendingToolApproval: SessionPausedAction | null | undefined
): string | null => {
  const directReason = resolveToolReason(execution);
  if (directReason) {
    return formatToolReasonText(directReason);
  }
  const pendingReason = resolvePendingToolReason(pendingToolApproval ?? null);
  if (pendingReason) {
    return formatToolReasonText(pendingReason);
  }
  return null;
};

export const resolveToolId = (execution: ToolExecutionRecord): string => {
  const resolvedFromMetadata = (execution.metadata as Record<string, unknown> | undefined)
    ?.resolvedToolId;
  if (typeof resolvedFromMetadata === 'string' && resolvedFromMetadata.trim().length > 0) {
    return resolvedFromMetadata;
  }
  return String(execution.toolId || execution.toolName || 'unknown_tool');
};

export const isBrowserToolExecution = (execution: ToolExecutionRecord): boolean => {
  const normalizedToolId = normalizeToolIdentifier(execution.toolId || execution.toolName || '');
  return normalizedToolId.startsWith('p1_browser');
};

export const getToolResultImagesDefault: GetToolResultImages = (
  contentItems,
  basePath,
  resolveStreamById
) => {
  if (!Array.isArray(contentItems) || contentItems.length === 0) {
    return [];
  }

  return contentItems
    .map(item => {
      if (!item || typeof item !== 'object') {
        return null;
      }
      const { type } = item as any;
      if (type === 'image' && typeof (item as any).url === 'string') {
        const url = (item as any).url as string;
        return { src: basePath ? `${basePath}${url}` : url, alt: (item as any).alt || 'Image' };
      }
      if (type === 'live_stream_frame') {
        const streamId = (item as any).streamId;
        if (typeof streamId === 'string') {
          const stream = resolveStreamById?.(streamId);
          const framePath = (item as any).path as string | undefined;
          if (stream && framePath) {
            return {
              src: framePath,
              alt: stream.windowName || stream.appName || 'Live stream frame',
            };
          }
        }
      }
      return null;
    })
    .filter(Boolean);
};

export const getToolResultAnnotationDefault: GetToolResultAnnotation = contentItems => {
  if (!Array.isArray(contentItems)) return null;
  for (const item of contentItems) {
    if (item && typeof item === 'object' && (item as any).type === 'annotation') {
      return item as any;
    }
  }
  return null;
};

export const renderToolContentBlocksDefault: RenderToolContentBlocks = (
  contentItems,
  fallbackText
) => {
  const blocks: React.ReactNode[] = [];

  const pushBlock = (node: React.ReactNode) => {
    if (!node) return;
    blocks.push(<Fragment key={blocks.length}>{node}</Fragment>);
  };

  if (!contentItems || contentItems.length === 0) {
    if (fallbackText) {
      return (
        <pre className="max-h-96 whitespace-pre-wrap overflow-y-auto overflow-x-auto bg-slate-950/60 p-3 text-[11px] font-mono text-slate-200">
          {fallbackText}
        </pre>
      );
    }
    return null;
  }

  contentItems.forEach(contentItem => {
    if (!contentItem || typeof contentItem !== 'object') {
      return;
    }
    const type = (contentItem as any).type as string | undefined;
    if (type === 'text' && typeof (contentItem as any).text === 'string') {
      pushBlock(
        <MarkdownRenderer
          content={(contentItem as any).text as string}
          className="prose prose-invert prose-sm max-w-none"
          enableBreaks
        />
      );
      return;
    }
    if (type === 'live_stream_frame' && typeof (contentItem as any).path === 'string') {
      const annotation = (contentItem as any).annotation as any;
      const annotationBox = computeNormalizedAnnotationBox(annotation?.box ?? null) as any;
      const annotationMetadata = extractAnnotationMetadata(annotation?.metadata);
      const label = (contentItem as any).label || (contentItem as any).displayName;
      pushBlock(
        <div className="space-y-2">
          <div className="text-xs text-slate-300">{label || 'Live stream frame'}</div>
          <SecureImage src={(contentItem as any).path as string} alt={label || 'Frame'} />
          {annotationBox && annotationMetadata ? (
            <div className="rounded-lg border border-slate-700/60 bg-slate-900/60 px-3 py-2 text-xs text-slate-300">
              <div className="text-[11px] uppercase tracking-wide text-slate-500 mb-2">
                Annotations
              </div>
              <div className="space-y-2">
                <div className="text-[11px] text-slate-300">
                  x: {annotationBox.x.toFixed(2)}, y: {annotationBox.y.toFixed(2)}, w:{' '}
                  {annotationBox.width.toFixed(2)}, h: {annotationBox.height.toFixed(2)}
                </div>
                <pre className="whitespace-pre-wrap bg-slate-950/40 p-3 text-[11px] font-mono text-slate-200/80 max-h-40 overflow-auto">
                  {JSON.stringify(annotationMetadata, null, 2)}
                </pre>
              </div>
            </div>
          ) : null}
        </div>
      );
      return;
    }
    if (type === 'image' && typeof (contentItem as any).url === 'string') {
      const url = (contentItem as any).url as string;
      pushBlock(
        <div className="space-y-2">
          <SecureImage src={url} alt={(contentItem as any).alt || 'Image'} />
          {(contentItem as any).caption ? (
            <div className="text-xs text-slate-400">{(contentItem as any).caption as string}</div>
          ) : null}
        </div>
      );
      return;
    }
    if (type === 'file') {
      const url = pickFilePreviewSource(contentItem as any);
      if (!url) {
        return;
      }
      const name = (contentItem as any).name || (contentItem as any).fileName || 'File';
      const mimeType =
        typeof (contentItem as any).mimeType === 'string'
          ? ((contentItem as any).mimeType as string)
          : undefined;
      if (isImageFileItem(contentItem as any, url)) {
        pushBlock(
          <div className="space-y-2">
            <SecureImage src={url} alt={name} />
            <div className="text-xs text-slate-400">{name}</div>
          </div>
        );
        return;
      }
      if (is3DModelFileItem(contentItem as any, url)) {
        pushBlock(
          <div className="space-y-2">
            <div className="h-72 min-h-72 overflow-hidden rounded-lg border border-slate-800/70 bg-slate-950/70">
              <Model3DPreview
                filePath={url}
                mimeType={mimeType}
                height="100%"
                showHeader
                viewResetKey={url}
              />
            </div>
            <div className="text-xs text-slate-400">{name}</div>
          </div>
        );
        return;
      }
      pushBlock(
        <div className="space-y-1 rounded-lg border border-slate-700/60 bg-slate-900/60 px-3 py-2 text-xs text-slate-300">
          <div className="text-[11px] uppercase tracking-wide text-slate-500">File</div>
          <a
            className="text-sky-300 underline"
            href={url}
            target="_blank"
            rel="noreferrer"
            onClick={event => {
              if (openExternalUrl(url)) {
                event.preventDefault();
              }
            }}
          >
            {name}
          </a>
        </div>
      );
      return;
    }
  });

  return <div className="flex flex-col gap-4">{blocks}</div>;
};

export const getToolResultTextDefault: GetToolResultText = raw => {
  if (!raw) return '';
  if (typeof raw === 'string') return raw;
  if (Array.isArray(raw)) {
    return raw
      .map(entry => {
        if (entry && typeof entry === 'object') {
          if (typeof (entry as any).text === 'string') return (entry as any).text as string;
          if (Array.isArray((entry as any).content)) {
            return (entry as any).content.map((item: any) => (item as any)?.text ?? '').join('\n');
          }
        }
        return '';
      })
      .filter(Boolean)
      .join('\n');
  }
  if (typeof raw === 'object') {
    try {
      return JSON.stringify(raw);
    } catch {
      return String(raw);
    }
  }
  return '';
};

export const getToolResultContentItemsDefault: GetToolResultContentItems = raw => {
  if (!raw) return [];
  if (Array.isArray(raw)) return raw as any[];
  if (typeof raw === 'object' && (raw as any).content) {
    const content = (raw as any).content;
    return Array.isArray(content) ? content : [content];
  }
  return [];
};

export const getToolExpandedPlainTextDefault: GetToolExpandedPlainText = (items, preview, raw) => {
  if (typeof raw === 'string') return raw;
  if (preview) return preview;
  if (!items || items.length === 0) return null;
  const textParts: string[] = [];
  items.forEach(item => {
    if (!item || typeof item !== 'object') return;
    if ((item as any).type === 'text' && typeof (item as any).text === 'string') {
      textParts.push((item as any).text as string);
    }
  });
  return textParts.length ? textParts.join('\n') : null;
};

export const resolveToolPreview = (
  tool: ToolExecutionRecord,
  liveStreams: LiveStream[],
  resolveStreamById?: (streamId: string) => LiveStream | null
) => {
  const normalizedToolId = normalizeToolIdentifier(tool.toolId || tool.toolName || '');
  const args = (tool.arguments || {}) as Record<string, unknown>;
  const previewMeta = (() => {
    const meta = (tool as any)._meta;
    return meta && typeof meta === 'object' ? (meta as Record<string, any>) : undefined;
  })();
  const preview = resolveToolPreviewFrame({
    normalizedToolId,
    args,
    metadata: previewMeta,
    executionId: typeof tool.id === 'string' ? tool.id : null,
    streams: liveStreams,
    resolveStreamById,
  });
  return { normalizedToolId, args, preview, previewMeta };
};

export const resolveStreamForExecution = (
  execution: ToolExecutionRecord,
  liveStreams: LiveStream[],
  resolveStreamById?: (streamId: string) => LiveStream | null
): { stream: LiveStream | null; streamId: string | null; frameTimestamp: number | null } => {
  const { preview, previewMeta, args } = resolveToolPreview(
    execution,
    liveStreams,
    resolveStreamById
  );
  const candidateStream =
    preview.stream ??
    (preview.streamId ? resolveStreamById?.(preview.streamId) : null) ??
    (previewMeta?.streamId ? resolveStreamById?.(previewMeta.streamId) : null) ??
    (previewMeta?.tabId ? resolveStreamById?.(String(previewMeta.tabId)) : null) ??
    (typeof (execution.metadata as any)?.tabId === 'string'
      ? resolveStreamById?.((execution.metadata as any).tabId as string)
      : null) ??
    (typeof args.tabId === 'string' || typeof args.tabId === 'number'
      ? resolveStreamById?.(String(args.tabId))
      : null) ??
    (previewMeta?.windowId ? resolveStreamById?.(previewMeta.windowId) : null) ??
    (typeof (execution.metadata as any)?.windowId === 'string'
      ? resolveStreamById?.((execution.metadata as any).windowId as string)
      : null) ??
    (typeof args.streamId === 'string' ? resolveStreamById?.(args.streamId) : null) ??
    (typeof args.windowId === 'string' ? resolveStreamById?.(args.windowId) : null) ??
    null;

  const resolvedStreamId =
    candidateStream?.streamId ??
    preview.streamId ??
    previewMeta?.streamId ??
    (previewMeta?.tabId ? String(previewMeta.tabId) : null) ??
    (typeof (execution.metadata as any)?.tabId === 'string'
      ? ((execution.metadata as any).tabId as string)
      : null) ??
    (typeof args.tabId === 'string' || typeof args.tabId === 'number'
      ? String(args.tabId)
      : null) ??
    previewMeta?.windowId ??
    (typeof (execution.metadata as any)?.streamId === 'string'
      ? ((execution.metadata as any).streamId as string)
      : null) ??
    (typeof (execution.metadata as any)?.windowId === 'string'
      ? ((execution.metadata as any).windowId as string)
      : null) ??
    (typeof args.streamId === 'string' ? (args.streamId as string) : null) ??
    (typeof args.windowId === 'string' ? (args.windowId as string) : null) ??
    null;

  const derivedFrameTimestamp =
    preview.frame && typeof preview.frame.timestamp === 'number'
      ? preview.frame.timestamp
      : (candidateStream?.frames?.[candidateStream.frames.length - 1]?.timestamp ?? null);

  return {
    stream: candidateStream ?? null,
    streamId: resolvedStreamId,
    frameTimestamp: derivedFrameTimestamp,
  };
};

export const summarizeUserAction = (
  execution: ToolExecutionRecord,
  liveStreams: LiveStream[],
  resolveStreamById?: (id: string) => LiveStream | null
) => {
  const toolName = execution.toolName || '';
  const canonicalToolName = canonicalizeToolIdentifier(toolName);
  const args = execution.arguments as Record<string, unknown> | undefined;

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

  const describeActionTarget = (exe: ToolExecutionRecord): string => {
    const { stream } = resolveStreamForExecution(exe, liveStreams, resolveStreamById);
    if (stream) {
      const title = deriveStreamTitle(stream.appName, stream.windowName);
      return title && title !== 'Stream' ? title : stream.windowName || stream.appName || 'Desktop';
    }

    const metadata = (exe.metadata as Record<string, unknown>) ?? {};
    const fallbackAppName = pickString(
      metadata.appName,
      args?.appName,
      metadata.appId,
      args?.appId
    );
    const fallbackWindowName = pickString(
      metadata.windowTitle,
      metadata.windowName,
      args?.windowTitle,
      args?.windowName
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

  if (canonicalToolName === 'p1_desktop') {
    const action = typeof args?.action === 'string' ? (args.action as string) : '';
    if (action === 'click') {
      const x = typeof args?.x === 'number' ? Math.round(args.x as number) : null;
      const y = typeof args?.y === 'number' ? Math.round(args.y as number) : null;
      const targetLabel = describeActionTarget(execution);
      if (x !== null && y !== null) {
        return `Clicked ${targetLabel} at (${x}, ${y})`;
      }
      return `Clicked ${targetLabel}`;
    }

    if (action === 'type') {
      const text = typeof args?.text === 'string' ? (args.text as string) : '';
      const target = describeActionTarget(execution);
      if (!text) {
        return `Typed into ${target}`;
      }
      const preview = text.length > 40 ? `${text.slice(0, 37)}…` : text;
      return `Typed “${preview}” into ${target}`;
    }

    if (action === 'scroll') {
      const direction = typeof args?.direction === 'string' ? (args.direction as string) : 'scroll';
      const amount =
        typeof args?.amount === 'number' ? Math.round(args.amount as number) : undefined;
      const targetLabel = describeActionTarget(execution);
      if (amount) {
        return `Scrolled ${targetLabel} ${direction} ${amount}px`;
      }
      return `Scrolled ${targetLabel} ${direction}`;
    }

    if (action === 'move_cursor') {
      const x = typeof args?.x === 'number' ? Math.round(args.x as number) : null;
      const y = typeof args?.y === 'number' ? Math.round(args.y as number) : null;
      const targetLabel = describeActionTarget(execution);
      if (x !== null && y !== null) {
        return `Moved cursor in ${targetLabel} to (${x}, ${y})`;
      }
      return `Moved cursor in ${targetLabel}`;
    }
  }

  return null;
};

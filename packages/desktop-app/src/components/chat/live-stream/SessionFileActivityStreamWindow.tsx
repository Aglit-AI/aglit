import { resolveSessionAssetSrc } from '@/components/shared/SecureMedia';

import { memo, useMemo } from 'react';

import type { FileFrame } from '@aglit-ai/types';
import { FileText, Files, Minus, Plus } from 'lucide-react';

import { useLiveStreamStore } from '../../../stores/liveStreamStore';
import { FilePreviewSurface } from '../shared/FilePreviewSurface';
import { CodePreview } from './CodePreview';
import { LiveStreamWindowFooter } from './LiveStreamWindowFooter';
import { LiveStreamWindowHeader } from './LiveStreamWindowHeader';
import type { FileStreamWindowProps } from './live-stream-props';
import {
  type SessionFileActivityItem,
  getSessionFileActivityItems,
} from './sessionFileActivityStream';

type DiffStats = {
  added: number;
  removed: number;
};

const summarizeDiff = (diff: string | null | undefined): DiffStats | null => {
  if (!diff) {
    return null;
  }

  let added = 0;
  let removed = 0;
  diff.split('\n').forEach(line => {
    if (line.startsWith('+++') || line.startsWith('---')) {
      return;
    }
    if (line.startsWith('+')) {
      added += 1;
    } else if (line.startsWith('-')) {
      removed += 1;
    }
  });

  return added > 0 || removed > 0 ? { added, removed } : null;
};

const getOperationClassName = (operation: SessionFileActivityItem['operation']): string => {
  switch (operation) {
    case 'create':
    case 'insert':
    case 'append':
      return 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200';
    case 'delete':
      return 'border-rose-500/30 bg-rose-500/10 text-rose-200';
    case 'update':
    case 'replace':
      return 'border-sky-500/30 bg-sky-500/10 text-sky-200';
    case 'revert':
      return 'border-amber-500/30 bg-amber-500/10 text-amber-200';
    case 'read':
    default:
      return 'border-slate-600/40 bg-slate-800/80 text-slate-200';
  }
};

const formatOperation = (operation: SessionFileActivityItem['operation']): string => {
  switch (operation) {
    case 'create':
      return 'Added';
    case 'delete':
      return 'Deleted';
    case 'replace':
      return 'Replaced';
    case 'insert':
      return 'Inserted';
    case 'append':
      return 'Appended';
    case 'revert':
      return 'Reverted';
    case 'update':
      return 'Modified';
    case 'read':
    default:
      return 'Viewed';
  }
};

const inferLanguageFromPath = (filePath: string): string | undefined => {
  const extension = filePath.split('.').pop()?.toLowerCase();
  if (!extension) {
    return undefined;
  }

  const aliases: Record<string, string> = {
    js: 'javascript',
    jsx: 'tsx',
    md: 'markdown',
    sh: 'bash',
    ts: 'typescript',
    yml: 'yaml',
  };
  return aliases[extension] ?? extension;
};

const getPreviewContent = (frame: FileFrame | null): string => {
  if (!frame) {
    return '';
  }
  return frame.diff || frame.after || '';
};

const shouldPreferSourcePreview = (item: SessionFileActivityItem): boolean => {
  const mimeType = item.mimeType?.toLowerCase() ?? '';
  const path = item.filePath.toLowerCase();
  return (
    mimeType.startsWith('image/') ||
    mimeType.startsWith('video/') ||
    mimeType.startsWith('audio/') ||
    mimeType.includes('pdf') ||
    /\.(avif|bmp|gif|heic|heif|jpe?g|png|svg|tiff?|webp|mp4|webm|mov|avi|mkv|m4v|mp3|wav|m4a|aac|ogg|oga|opus|flac|pdf)$/i.test(
      path
    )
  );
};

const buildPreviewSourceUrl = (
  event: FileStreamWindowProps['event'],
  item: SessionFileActivityItem | null
): string | null => {
  if (!item?.preferredPath && !item?.filePath) {
    return null;
  }

  return (
    resolveSessionAssetSrc([item.preferredPath, item.filePath], {
      hostFileContext: {
        agentId: event.agentId,
        sessionId: event.sessionId,
      },
    }) ?? null
  );
};

export const SessionFileActivityStreamWindow = memo(function SessionFileActivityStreamWindow({
  event,
  variant = 'full',
  onClose,
  showControls = true,
  className,
  borderless = false,
}: FileStreamWindowProps) {
  const sessionId = event.sessionId ?? null;
  const sessionStreams = useLiveStreamStore(state =>
    sessionId ? (state.streams[sessionId] ?? null) : null
  );
  const items = useMemo(
    () =>
      getSessionFileActivityItems(sessionStreams ? Object.values(sessionStreams) : [], sessionId),
    [sessionId, sessionStreams]
  );
  const footerText = `${items.length} file${items.length === 1 ? '' : 's'} viewed or edited in this session`;

  return (
    <div
      className={`stream-window-theme flex h-full min-h-0 flex-col overflow-hidden rounded-xl border border-slate-800/70 bg-slate-950 text-slate-100 shadow-2xl ${className ?? ''}`}
    >
      {!borderless ? (
        <LiveStreamWindowHeader
          title="Files"
          appId="Files"
          windowTitle={footerText}
          appIcon={event.appIcon}
          variant={variant}
          status={event.status}
          showControls={showControls}
          onClose={onClose}
          stream={event}
        />
      ) : null}

      <div className="flex min-h-0 flex-1 flex-col overflow-hidden p-3">
        <div className="flex items-center gap-2 border-b border-slate-800/70 px-1 pb-2 text-xs font-medium text-slate-300">
          <Files className="h-4 w-4 text-sky-300" />
          <span>Session file activity</span>
        </div>
        <div className="min-h-0 flex-1 space-y-3 overflow-auto pt-3">
          {items.length > 0 ? (
            items.map(item => (
              <SessionFileActivityCard key={item.stream.streamId} event={event} item={item} />
            ))
          ) : (
            <div className="flex h-40 items-center justify-center text-xs text-slate-500">
              No file activity yet.
            </div>
          )}
        </div>
      </div>

      {!borderless ? <LiveStreamWindowFooter text={footerText} variant={variant} /> : null}
    </div>
  );
});

function SessionFileActivityCard({
  event,
  item,
}: {
  event: FileStreamWindowProps['event'];
  item: SessionFileActivityItem;
}) {
  const diffStats = summarizeDiff(item.diff);
  const sourceUrl = buildPreviewSourceUrl(event, item);
  const previewContent = getPreviewContent(item.latestFrame ?? null);
  const preferSourcePreview = shouldPreferSourcePreview(item);

  return (
    <article className="overflow-hidden rounded-lg border border-slate-800/70 bg-slate-950/70">
      <div className="flex min-w-0 items-center justify-between gap-3 border-b border-slate-800/70 px-3 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <FileText className="h-4 w-4 shrink-0 text-slate-400" />
          <span className="truncate text-xs font-semibold text-slate-100">{item.fileName}</span>
          <span
            className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-medium ${getOperationClassName(
              item.operation
            )}`}
          >
            {formatOperation(item.operation)}
          </span>
        </div>
        {diffStats ? (
          <div className="flex shrink-0 items-center gap-2 font-mono text-[11px]">
            <span className="inline-flex items-center gap-0.5 text-emerald-300">
              <Plus className="h-3 w-3" />
              {diffStats.added}
            </span>
            <span className="inline-flex items-center gap-0.5 text-rose-300">
              <Minus className="h-3 w-3" />
              {diffStats.removed}
            </span>
          </div>
        ) : null}
      </div>
      <div className="p-3">
        {item.diff ? (
          <CodePreview
            value={item.diff}
            language="diff"
            className="min-h-[260px] max-h-[min(56vh,520px)] rounded-lg border border-slate-800/70"
            scrollable
            showLineNumbers
            textSize="sm"
          />
        ) : previewContent && !preferSourcePreview ? (
          <CodePreview
            value={previewContent}
            language={inferLanguageFromPath(item.filePath)}
            className="min-h-[260px] max-h-[min(56vh,520px)] rounded-lg border border-slate-800/70"
            scrollable
            showLineNumbers
            textSize="sm"
          />
        ) : sourceUrl ? (
          <FilePreviewSurface
            filePath={item.filePath}
            sourceUrl={sourceUrl}
            mimeType={item.mimeType ?? undefined}
            maxHeightClassName="min-h-[260px] max-h-[min(56vh,520px)]"
          />
        ) : (
          <div className="flex h-24 items-center justify-center text-xs text-slate-500">
            Preview unavailable
          </div>
        )}
      </div>
    </article>
  );
}

import { resolveSessionAssetSrc } from '@/components/shared/SecureMedia';

import { memo, useMemo } from 'react';

import type { FileFrame } from '@aglit-ai/types';
import { FileText, Files, Minus, Plus } from 'lucide-react';

import { useLiveStreamStore } from '../../../stores/liveStreamStore';
import { FilePreviewSurface, inferPreviewKind } from '../shared/FilePreviewSurface';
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
      return 'border-black/10 bg-white/55 text-black';
    case 'delete':
      return 'border-black/10 bg-white/55 text-black';
    case 'update':
    case 'replace':
      return 'border-black/10 bg-white/55 text-black';
    case 'revert':
      return 'border-black/10 bg-white/55 text-black';
    case 'read':
    default:
      return 'border-black/10 bg-white/55 text-black';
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
  hideWindowHeader = false,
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
  const footerText = `${items.length} file${items.length === 1 ? '' : 's'} changed in this session`;

  return (
    <div
      className={`stream-window-theme flex h-full min-h-0 flex-col overflow-hidden ${
        hideWindowHeader
          ? ''
          : 'rounded-xl border border-black/10 bg-white/55 text-black shadow-2xl'
      } ${className ?? ''}`}
    >
      {!borderless && !hideWindowHeader ? (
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

      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <div className="flex items-center gap-2 border-b border-black/10 px-1 pb-2 text-xs font-medium text-black">
          <Files className="h-4 w-4 text-black" />
          <span>Session file activity</span>
        </div>
        {items.length > 0 ? (
          <div className="min-h-0 flex-1 overflow-auto">
            <div className="min-h-full md:grid md:grid-cols-[18rem_minmax(0,1fr)]">
              <aside className="border-b border-black/10 bg-white/35 md:sticky md:top-0 md:self-start md:border-b-0 md:border-r md:border-black/10">
                <div className="px-3 py-2 text-[10px] font-semibold uppercase tracking-normal text-black/55">
                  Changed files
                </div>
                {items.map(item => (
                  <SessionFileActivitySidebarItem key={item.stream.streamId} item={item} />
                ))}
              </aside>
              <div className="min-w-0">
                <div className="space-y-5 p-3 md:p-4">
                  {items.map(item => (
                    <SessionFileActivityDiffSection
                      key={item.stream.streamId}
                      event={event}
                      item={item}
                    />
                  ))}
                </div>
              </div>
            </div>
          </div>
        ) : (
          <div className="min-h-0 flex-1 overflow-auto p-3">
            <div className="flex h-40 items-center justify-center text-xs text-slate-500">
              No file changes yet.
            </div>
          </div>
        )}
      </div>

      {!borderless ? <LiveStreamWindowFooter text={footerText} variant={variant} /> : null}
    </div>
  );
});

function SessionFileActivitySidebarItem({ item }: { item: SessionFileActivityItem }) {
  const diffStats = summarizeDiff(item.diff);
  return (
    <div className="flex min-w-0 items-center gap-2 border-t border-black/10 px-3 py-2">
      <FileText className="h-3.5 w-3.5 shrink-0 text-black/55" />
      <div className="min-w-0 flex-1">
        <div
          className="truncate font-mono text-[11px] text-black"
          style={{ direction: 'rtl', textAlign: 'left' }}
          title={item.displayPath}
        >
          {item.displayPath}
        </div>
        <div className="mt-0.5 text-[10px] text-black/55">{formatOperation(item.operation)}</div>
      </div>
      {diffStats ? (
        <div className="shrink-0 font-mono text-[10px]">
          <span className="text-black">+{diffStats.added}</span>{' '}
          <span className="text-black/65">-{diffStats.removed}</span>
        </div>
      ) : null}
    </div>
  );
}

function SessionFileActivityDiffSection({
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
  const sourcePreviewKind = sourceUrl
    ? inferPreviewKind(item.filePath, item.mimeType ?? undefined)
    : 'unknown';
  const hasSourcePreview =
    Boolean(sourceUrl) && sourcePreviewKind !== 'unknown' && sourcePreviewKind !== 'model3d';

  if (!item.diff && !(previewContent && !preferSourcePreview) && !hasSourcePreview) {
    return null;
  }

  return (
    <article className="overflow-hidden rounded-lg border border-black/10 bg-white/55">
      <div className="flex min-w-0 items-center justify-between gap-3 border-b border-black/10 px-3 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <FileText className="h-4 w-4 shrink-0 text-black/65" />
          <span
            className="truncate font-mono text-xs font-semibold text-black"
            style={{ direction: 'rtl', textAlign: 'left' }}
            title={item.displayPath}
          >
            {item.displayPath}
          </span>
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
            <span className="inline-flex items-center gap-0.5 text-black">
              <Plus className="h-3 w-3" />
              {diffStats.added}
            </span>
            <span className="inline-flex items-center gap-0.5 text-black/65">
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
            className="rounded-lg border border-black/10"
            scrollable={false}
            showLineNumbers
            textSize="sm"
          />
        ) : previewContent && !preferSourcePreview ? (
          <CodePreview
            value={previewContent}
            language={inferLanguageFromPath(item.filePath)}
            className="rounded-lg border border-black/10"
            scrollable={false}
            showLineNumbers
            textSize="sm"
          />
        ) : hasSourcePreview ? (
          <FilePreviewSurface
            filePath={item.filePath}
            sourceUrl={sourceUrl}
            mimeType={item.mimeType ?? undefined}
            maxHeightClassName="min-h-[260px] max-h-[min(56vh,520px)]"
          />
        ) : null}
      </div>
    </article>
  );
}

import { resolveSessionAssetSrc } from '@/components/shared/SecureMedia';

import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

import type { FileFrame } from '@aglit-ai/types';
import { FileText, Minus, Plus } from 'lucide-react';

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
      return 'border-black/10 bg-white text-black';
    case 'delete':
      return 'border-black/10 bg-white text-black';
    case 'update':
    case 'replace':
      return 'border-black/10 bg-white text-black';
    case 'revert':
      return 'border-black/10 bg-white text-black';
    case 'read':
    default:
      return 'border-black/10 bg-white text-black';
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
        employeeId: event.employeeId,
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
    () => getSessionFileActivityItems(
      sessionStreams ? [...Object.values(sessionStreams).filter(stream => stream.streamId !== event.streamId), event] : [event],
      sessionId
    ),
    [event, sessionId, sessionStreams]
  );
  const requestedItem = items.find(item => item.stream.streamId === event.streamId);
  const [selectedFilePath, setSelectedFilePath] = useState<string | null>(null);
  const selectedItem =
    items.find(item => item.filePath === selectedFilePath) ?? requestedItem ?? items[0] ?? null;

  useEffect(() => {
    setSelectedFilePath(null);
  }, [event.streamId]);

  useEffect(() => {
    if (items.length === 0) {
      setSelectedFilePath(null);
      return;
    }
    if (!selectedFilePath || !items.some(item => item.filePath === selectedFilePath)) {
      setSelectedFilePath(requestedItem?.filePath ?? items[0]?.filePath ?? null);
    }
  }, [items, requestedItem, selectedFilePath]);

  return (
    <div
      className={`stream-window-theme flex h-full min-h-0 flex-col overflow-hidden !bg-white text-black ${
        hideWindowHeader
          ? ''
          : 'rounded-xl border border-black/10 bg-white text-black shadow-2xl'
      } ${className ?? ''}`}
    >
      {!borderless && !hideWindowHeader ? (
        <LiveStreamWindowHeader
          title="Files"
          appId="Files"
          windowTitle="Modified in this session"
          appIcon={event.appIcon}
          variant={variant}
          status={event.status}
          showControls={showControls}
          onClose={onClose}
          stream={event}
        />
      ) : null}

      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        {items.length > 0 ? (
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden md:flex-row">
            <aside className="flex max-h-48 min-h-0 w-full shrink-0 flex-col overflow-hidden border-b border-black/10 bg-neutral-50 md:max-h-none md:h-full md:w-72 md:border-b-0 md:border-r md:border-black/10">
              <div className="shrink-0 px-3 py-2.5">
                <div className="text-sm font-medium leading-5 text-black">Modified in this session</div>
                <div className="mt-0.5 text-xs leading-4 text-black/50">
                  {items.length} file{items.length === 1 ? '' : 's'}
                </div>
              </div>
              <div
                data-testid="session-file-activity-sidebar-list"
                className="min-h-0 flex-1 overflow-y-auto overscroll-contain"
              >
                {items.map(item => (
                  <SessionFileActivitySidebarItem
                    key={item.stream.streamId}
                    item={item}
                    selected={selectedItem?.filePath === item.filePath}
                    onSelect={() => setSelectedFilePath(item.filePath)}
                  />
                ))}
              </div>
            </aside>
            <div className="min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain">
              {selectedItem ? (
                <div className="p-3 md:p-4">
                  <SessionFileActivityDiffSection event={event} item={selectedItem} />
                </div>
              ) : null}
            </div>
          </div>
        ) : (
          <div className="min-h-0 flex-1 overflow-y-auto p-3">
            <div className="flex h-40 items-center justify-center text-xs text-slate-500">
              No file changes yet.
            </div>
          </div>
        )}
      </div>

      {!borderless && !hideWindowHeader ? (
        <LiveStreamWindowFooter
          text={`${items.length} file${items.length === 1 ? '' : 's'}`}
          variant={variant}
        />
      ) : null}
    </div>
  );
});

function SessionFileActivitySidebarItem({
  item,
  selected,
  onSelect,
}: {
  item: SessionFileActivityItem;
  selected: boolean;
  onSelect: () => void;
}) {
  const diffStats = summarizeDiff(item.diff);
  const rowRef = useRef<HTMLButtonElement>(null);

  useLayoutEffect(() => {
    const row = rowRef.current;
    const list = row?.parentElement;
    if (!selected || !row || !list) {
      return;
    }

    const rowBounds = row.getBoundingClientRect();
    const listBounds = list.getBoundingClientRect();
    if (rowBounds.top < listBounds.top) {
      list.scrollTop += rowBounds.top - listBounds.top;
    } else if (rowBounds.bottom > listBounds.bottom) {
      list.scrollTop += rowBounds.bottom - listBounds.bottom;
    }
  }, [selected]);

  return (
    <button
      ref={rowRef}
      type="button"
      onClick={onSelect}
      className={`flex w-full min-w-0 items-center gap-2 border-t border-black/10 px-3 py-2 text-left transition-colors ${
        selected ? 'bg-black/[0.06]' : 'hover:bg-black/[0.04]'
      }`}
      aria-current={selected ? 'true' : undefined}
      title={item.displayPath}
    >
      <FileText className="h-3.5 w-3.5 shrink-0 text-black/55" />
      <div className="min-w-0 flex-1">
        <div className="truncate text-[12px] font-medium text-black">{item.fileName}</div>
        <div className="mt-0.5 text-[10px] text-black/55">{formatOperation(item.operation)}</div>
      </div>
      {diffStats ? (
        <div className="shrink-0 font-mono text-[10px]">
          <span className="text-black">+{diffStats.added}</span>{' '}
          <span className="text-black/65">-{diffStats.removed}</span>
        </div>
      ) : null}
    </button>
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
    <article className="overflow-hidden rounded-lg border border-black/10 bg-white">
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

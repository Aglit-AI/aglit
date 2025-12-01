import { memo, useCallback, useEffect, useMemo, useState } from 'react';

import type { LiveStream } from '@aglit-ai/types';
import { Check, ChevronLeft, ChevronRight, Copy, Download, MoreHorizontal } from 'lucide-react';

import api from '../../../hooks/api';
import { useToast } from '../../../hooks/useToast';
import { Dialog } from '../../Dialog';

type DebuggerTab = 'overview' | 'tools' | 'frames' | 'settings';

interface LiveStreamDebuggerProps {
  stream: LiveStream;
  browserProfileId?: string;
  isOpen: boolean;
  onClose: () => void;
}

/**
 * Copy text to clipboard with feedback.
 */
async function copyToClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/**
 * Download JSON as a file.
 */
function downloadJson(data: unknown, filename: string) {
  const json = JSON.stringify(data, null, 2);
  const blob = new Blob([json], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

/**
 * Tab button component.
 */
const TabButton = memo(function TabButton({
  label,
  isActive,
  onClick,
  count,
}: {
  label: string;
  isActive: boolean;
  onClick: () => void;
  count?: number;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`px-4 py-2 text-sm font-medium transition-colors border-b-2 ${
        isActive
          ? 'text-sky-400 border-sky-400'
          : 'text-slate-400 border-transparent hover:text-slate-200 hover:border-slate-600'
      }`}
    >
      {label}
      {count !== undefined && (
        <span className="ml-1.5 px-1.5 py-0.5 text-xs rounded-full bg-slate-700 text-slate-300">
          {count}
        </span>
      )}
    </button>
  );
});

/**
 * Copyable field row.
 */
const CopyableField = memo(function CopyableField({
  label,
  value,
}: {
  label: string;
  value: string | number | null | undefined;
}) {
  const [copied, setCopied] = useState(false);
  const displayValue = value?.toString() ?? '—';

  const handleCopy = useCallback(async () => {
    if (value == null) return;
    const success = await copyToClipboard(value.toString());
    if (success) {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  }, [value]);

  return (
    <div className="flex items-start justify-between py-2 border-b border-slate-800/50">
      <span className="text-xs text-slate-400 uppercase tracking-wide">{label}</span>
      <div className="flex items-center gap-2">
        <span
          className="text-sm text-slate-200 font-mono text-right break-all"
          title={displayValue}
        >
          {displayValue}
        </span>
        {value != null && (
          <button
            type="button"
            onClick={handleCopy}
            className="p-1 rounded text-slate-500 hover:text-slate-300 hover:bg-slate-800 transition-colors"
            title="Copy to clipboard"
          >
            {copied ? (
              <Check className="h-3.5 w-3.5 text-green-400" />
            ) : (
              <Copy className="h-3.5 w-3.5" />
            )}
          </button>
        )}
      </div>
    </div>
  );
});

/**
 * Overview tab content.
 */
const OverviewTab = memo(function OverviewTab({ stream }: { stream: LiveStream }) {
  return (
    <div className="space-y-1">
      <CopyableField label="Stream ID" value={stream.streamId} />
      <CopyableField label="Session ID" value={stream.sessionId} />
      <CopyableField label="Agent ID" value={stream.agentId} />
      <CopyableField label="App ID" value={stream.appId} />
      <CopyableField label="App Name" value={stream.appName} />
      <CopyableField label="Window ID" value={stream.windowId} />
      <CopyableField label="Window Name" value={stream.windowName} />
      <CopyableField label="Status" value={stream.status} />
      <CopyableField
        label="Created At"
        value={stream.createdAt ? new Date(stream.createdAt).toISOString() : null}
      />
      <CopyableField
        label="Updated At"
        value={stream.updatedAt ? new Date(stream.updatedAt).toISOString() : null}
      />
      <CopyableField label="Total Frames" value={stream.frames?.length ?? 0} />
      <CopyableField label="Total Annotations" value={stream.annotations?.length ?? 0} />
    </div>
  );
});

/**
 * Tools/Annotations tab content.
 */
const ToolsTab = memo(function ToolsTab({ stream }: { stream: LiveStream }) {
  const annotations = stream.annotations ?? [];

  if (annotations.length === 0) {
    return (
      <div className="flex items-center justify-center py-12 text-slate-500 text-sm">
        No tool annotations available
      </div>
    );
  }

  return (
    <div className="space-y-3 max-h-[400px] overflow-y-auto">
      {annotations.map((annotation, idx) => (
        <div
          key={`${annotation.timestamp}-${idx}`}
          className="p-3 rounded-lg bg-slate-800/50 border border-slate-700/50"
        >
          <div className="flex items-start justify-between mb-2">
            <span className="text-xs text-slate-400">
              {new Date(annotation.timestamp).toLocaleTimeString()}
            </span>
            {annotation.action && (
              <span className="px-2 py-0.5 text-xs rounded bg-sky-900/50 text-sky-300 border border-sky-700/50">
                {annotation.action}
              </span>
            )}
          </div>
          {annotation.toolReason && (
            <p className="text-sm text-slate-200 mb-2">{annotation.toolReason}</p>
          )}
          {'coordinates' in annotation && annotation.coordinates && (
            <div className="text-xs text-slate-400 font-mono">
              Coordinates: ({annotation.coordinates.x}, {annotation.coordinates.y})
            </div>
          )}
        </div>
      ))}
    </div>
  );
});

/**
 * Frames tab content with pagination.
 */
const FramesTab = memo(function FramesTab({ stream }: { stream: LiveStream }) {
  const frames = stream.frames ?? [];
  const [page, setPage] = useState(0);
  const pageSize = 10;
  const totalPages = Math.ceil(frames.length / pageSize);

  const pageFrames = useMemo(() => {
    const start = page * pageSize;
    return frames.slice(start, start + pageSize);
  }, [frames, page]);

  if (frames.length === 0) {
    return (
      <div className="flex items-center justify-center py-12 text-slate-500 text-sm">
        No frames available
      </div>
    );
  }

  return (
    <div>
      {/* Pagination controls */}
      <div className="flex items-center justify-between mb-4 pb-3 border-b border-slate-700">
        <span className="text-sm text-slate-400">
          Showing {page * pageSize + 1}–{Math.min((page + 1) * pageSize, frames.length)} of{' '}
          {frames.length} frames
        </span>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setPage(p => Math.max(0, p - 1))}
            disabled={page === 0}
            className="p-1.5 rounded text-slate-400 hover:text-slate-200 hover:bg-slate-800 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
          >
            <ChevronLeft className="h-4 w-4" />
          </button>
          <span className="text-sm text-slate-300 min-w-[60px] text-center">
            {page + 1} / {totalPages}
          </span>
          <button
            type="button"
            onClick={() => setPage(p => Math.min(totalPages - 1, p + 1))}
            disabled={page >= totalPages - 1}
            className="p-1.5 rounded text-slate-400 hover:text-slate-200 hover:bg-slate-800 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
          >
            <ChevronRight className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Frame list */}
      <div className="space-y-2 max-h-[350px] overflow-y-auto">
        {pageFrames.map((frame, idx) => {
          const globalIdx = page * pageSize + idx;
          return (
            <div
              key={`${frame.timestamp}-${globalIdx}`}
              className="p-3 rounded-lg bg-slate-800/50 border border-slate-700/50"
            >
              <div className="flex items-start justify-between mb-2">
                <span className="text-xs font-medium text-slate-300">Frame #{globalIdx + 1}</span>
                <span className="text-xs text-slate-400">
                  {new Date(frame.timestamp).toLocaleTimeString()}
                </span>
              </div>
              <div className="flex items-center gap-2 mb-2">
                <span className="px-2 py-0.5 text-xs rounded bg-slate-700 text-slate-300">
                  {frame.type}
                </span>
                {'format' in frame && typeof frame.format === 'string' && frame.format && (
                  <span className="px-2 py-0.5 text-xs rounded bg-slate-700/50 text-slate-400">
                    {frame.format}
                  </span>
                )}
              </div>
              {'src' in frame && typeof frame.src === 'string' && frame.src && (
                <div className="text-xs text-slate-400 font-mono truncate" title={frame.src}>
                  {frame.src.length > 80 ? frame.src.slice(0, 80) + '…' : frame.src}
                </div>
              )}
              {'text' in frame && typeof frame.text === 'string' && frame.text && (
                <div className="text-xs text-slate-400 font-mono mt-1 max-h-[60px] overflow-hidden">
                  {frame.text.slice(0, 200)}
                  {frame.text.length > 200 ? '…' : ''}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
});

/**
 * Settings tab content for browser streams.
 */
const SettingsTab = memo(function SettingsTab({
  stream,
  browserProfileId,
}: {
  stream: LiveStream;
  browserProfileId?: string;
}) {
  const toast = useToast();
  const [launching, setLaunching] = useState(false);

  const handleLaunchProfile = useCallback(async () => {
    if (!browserProfileId) {
      return;
    }
    setLaunching(true);
    try {
      const response = await api.call({
        method: 'POST',
        path: '/browser-profiles/:profileId/launch',
        params: { profileId: browserProfileId },
        body: {
          headless: false,
          forkProfile: false,
        },
      });

      if (response.success) {
        toast.success('Opening browser profile. Complete the login in the new window.');
      } else {
        toast.error(response.error || 'Failed to open browser profile.');
      }
    } catch (error) {
      console.error('Failed to open browser profile:', error);
      toast.error('Failed to open browser profile. Ensure the browser agent is reachable.');
    } finally {
      setLaunching(false);
    }
  }, [browserProfileId, toast]);

  if (stream.appId !== 'browser') {
    return (
      <div className="rounded-xl border border-slate-800/70 bg-slate-900/70 p-4 text-sm text-slate-300">
        No stream-specific settings are available for this resource yet.
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="rounded-2xl border border-slate-800/70 bg-slate-900/60 p-4">
        <div className="space-y-3">
          <div>
            <h3 className="text-sm font-semibold uppercase tracking-wide text-slate-200">
              Manage credentials
            </h3>
            <p className="mt-1 text-sm text-slate-300">
              Open the shared browser profile used for this session to sign in directly. This uses
              the same profile instance shown on the Browser page (no forking), so any saved cookies
              or logins persist.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={handleLaunchProfile}
              disabled={!browserProfileId || launching}
              className="inline-flex items-center justify-center rounded-lg border border-sky-500/60 bg-sky-500/10 px-4 py-2 text-sm font-semibold text-sky-100 transition-colors hover:border-sky-400 hover:bg-sky-500/20 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {launching ? 'Opening…' : 'Open browser'}
            </button>
            {browserProfileId ? (
              <span className="text-xs text-slate-400">
                Profile ID:{' '}
                <code className="rounded bg-slate-800 px-1.5 py-0.5 text-[11px] text-slate-200">
                  {browserProfileId}
                </code>
              </span>
            ) : (
              <span className="text-xs text-amber-300">
                This session did not capture a browser profile ID.
              </span>
            )}
          </div>

          <p className="text-xs text-slate-400">
            When you log in here, authorization cookies will be re-used in subsequent sessions.
          </p>
        </div>
      </div>
    </div>
  );
});

/**
 * LiveStreamDebugger - Dialog to inspect stream details, tools, and frames.
 * Only available in development mode.
 */
export const LiveStreamDebugger = memo(function LiveStreamDebugger({
  stream,
  browserProfileId,
  isOpen,
  onClose,
}: LiveStreamDebuggerProps) {
  const [activeTab, setActiveTab] = useState<DebuggerTab>('overview');
  const [copied, setCopied] = useState(false);

  const handleCopyAll = useCallback(async () => {
    const success = await copyToClipboard(JSON.stringify(stream, null, 2));
    if (success) {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  }, [stream]);

  const handleDownload = useCallback(() => {
    const filename = `livestream-${stream.streamId?.slice(0, 8) ?? 'unknown'}-${Date.now()}.json`;
    downloadJson(stream, filename);
  }, [stream]);

  const framesCount = stream.frames?.length ?? 0;
  const annotationsCount = stream.annotations?.length ?? 0;
  const isBrowserStream = stream.appId === 'browser';

  useEffect(() => {
    if (!isBrowserStream && activeTab === 'settings') {
      setActiveTab('overview');
    }
  }, [activeTab, isBrowserStream]);

  return (
    <Dialog
      isOpen={isOpen}
      onClose={onClose}
      title="Live Stream Debugger"
      maxWidth="3xl"
      showCloseButton
    >
      <div className="min-h-[500px]">
        {/* Tabs */}
        <div className="flex items-center justify-between border-b border-slate-700 mb-4">
          <div className="flex">
            <TabButton
              label="Overview"
              isActive={activeTab === 'overview'}
              onClick={() => setActiveTab('overview')}
            />
            <TabButton
              label="Tools"
              isActive={activeTab === 'tools'}
              onClick={() => setActiveTab('tools')}
              count={annotationsCount}
            />
            <TabButton
              label="Frames"
              isActive={activeTab === 'frames'}
              onClick={() => setActiveTab('frames')}
              count={framesCount}
            />
            {isBrowserStream && (
              <TabButton
                label="Settings"
                isActive={activeTab === 'settings'}
                onClick={() => setActiveTab('settings')}
              />
            )}
          </div>
          <div className="flex items-center gap-2 pb-2">
            <button
              type="button"
              onClick={handleCopyAll}
              className="flex items-center gap-1.5 px-3 py-1.5 text-xs rounded-lg bg-slate-800 text-slate-300 hover:bg-slate-700 hover:text-slate-100 transition-colors border border-slate-700"
              title="Copy entire stream object"
            >
              {copied ? (
                <Check className="h-3.5 w-3.5 text-green-400" />
              ) : (
                <Copy className="h-3.5 w-3.5" />
              )}
              <span>{copied ? 'Copied!' : 'Copy JSON'}</span>
            </button>
            <button
              type="button"
              onClick={handleDownload}
              className="flex items-center gap-1.5 px-3 py-1.5 text-xs rounded-lg bg-slate-800 text-slate-300 hover:bg-slate-700 hover:text-slate-100 transition-colors border border-slate-700"
              title="Download stream as JSON file"
            >
              <Download className="h-3.5 w-3.5" />
              <span>Download</span>
            </button>
          </div>
        </div>

        {/* Tab content */}
        {activeTab === 'overview' && <OverviewTab stream={stream} />}
        {activeTab === 'tools' && <ToolsTab stream={stream} />}
        {activeTab === 'frames' && <FramesTab stream={stream} />}
        {activeTab === 'settings' && isBrowserStream && (
          <SettingsTab stream={stream} browserProfileId={browserProfileId} />
        )}
      </div>
    </Dialog>
  );
});

/**
 * Settings button that opens the debugger dialog for the current stream.
 */
export const LiveStreamDebugButton = memo(function LiveStreamDebugButton({
  stream,
  browserProfileId,
}: {
  stream: LiveStream;
  browserProfileId?: string;
}) {
  const [isOpen, setIsOpen] = useState(false);

  return (
    <>
      <button
        type="button"
        onClick={() => setIsOpen(true)}
        className="p-1.5 rounded-md text-slate-400 hover:text-slate-100 hover:bg-slate-800 transition-colors"
        title="Stream settings"
      >
        <MoreHorizontal className="h-4 w-4" />
      </button>
      <LiveStreamDebugger
        stream={stream}
        browserProfileId={browserProfileId}
        isOpen={isOpen}
        onClose={() => setIsOpen(false)}
      />
    </>
  );
});

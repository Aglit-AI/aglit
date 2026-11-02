import { useTypedTranslation } from '@/i18n';

import { memo, useCallback, useEffect, useMemo, useState } from 'react';

import type { LiveStream } from '@aglit-ai/types';
import { Check, ChevronLeft, ChevronRight, Copy, Download, MoreVertical } from 'lucide-react';

import { p1_profileTools } from '../../../generated/tool-client';
import { useToast } from '../../../hooks/useToast';
import { isDeferredToolExecutionResult } from '../../../hooks/useToolsAPI';
import { useProviderSettingsStore } from '../../../stores/providerSettingsStore';
import { openExternalUrl } from '../../../utils/externalLinks';
import { Dialog } from '../../Dialog';
import { SecureImage } from '../../shared/SecureMedia';

type DebuggerTab = 'overview' | 'tools' | 'frames' | 'settings';

/** Browser bundle IDs - browsers are apps with these specific bundle IDs */
const BROWSER_BUNDLE_IDS = new Set([
  'com.google.Chrome',
  'com.apple.Safari',
  'org.mozilla.firefox',
  'com.microsoft.edgemac',
]);

/** Check if an appId is a browser bundle ID */
const isBrowserAppId = (appId: string | undefined): boolean =>
  Boolean(appId && BROWSER_BUNDLE_IDS.has(appId));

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
  const { t } = useTypedTranslation();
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
            title={t('liveStream.debugger.actions.copyToClipboard')}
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
  const { t } = useTypedTranslation();

  return (
    <div className="space-y-1">
      <CopyableField label={t('liveStream.debugger.overview.streamId')} value={stream.streamId} />
      <CopyableField label={t('liveStream.debugger.overview.sessionId')} value={stream.sessionId} />
      <CopyableField label={t('liveStream.debugger.overview.agentId')} value={stream.agentId} />
      <CopyableField label={t('liveStream.debugger.overview.appId')} value={stream.appId} />
      <CopyableField label={t('liveStream.debugger.overview.appName')} value={stream.appName} />
      <CopyableField label={t('liveStream.debugger.overview.windowId')} value={stream.windowId} />
      <CopyableField label="Tab ID" value={stream.tabId ?? null} />
      <CopyableField label="Tab Name" value={stream.tabName ?? null} />
      <CopyableField
        label={t('liveStream.debugger.overview.windowName')}
        value={stream.windowName}
      />
      <CopyableField label={t('liveStream.debugger.overview.status')} value={stream.status} />
      <CopyableField
        label={t('liveStream.debugger.overview.createdAt')}
        value={stream.createdAt ? new Date(stream.createdAt).toISOString() : null}
      />
      <CopyableField
        label={t('liveStream.debugger.overview.updatedAt')}
        value={stream.updatedAt ? new Date(stream.updatedAt).toISOString() : null}
      />
      <CopyableField
        label={t('liveStream.debugger.overview.totalFrames')}
        value={stream.frames?.length ?? 0}
      />
      <CopyableField
        label={t('liveStream.debugger.overview.totalAnnotations')}
        value={stream.annotations?.length ?? 0}
      />
    </div>
  );
});

/**
 * Tools/Annotations tab content - shows aggregated tool counts similar to session settings.
 */
const ToolsTab = memo(function ToolsTab({ stream }: { stream: LiveStream }) {
  const { t } = useTypedTranslation();
  const annotations = stream.annotations ?? [];

  // Aggregate annotations by action type
  const toolSummary = useMemo(() => {
    const counts = new Map<string, { action: string; count: number }>();
    for (const annotation of annotations) {
      const action = annotation.action || t('liveStream.debugger.tools.unknownAction');
      const existing = counts.get(action);
      if (existing) {
        existing.count++;
      } else {
        counts.set(action, { action, count: 1 });
      }
    }
    return Array.from(counts.values()).sort((a, b) => b.count - a.count);
  }, [annotations]);

  if (annotations.length === 0) {
    return (
      <div className="flex items-center justify-center py-12 text-slate-500 text-sm">
        {t('liveStream.debugger.tools.empty')}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Tool summary - similar to session settings */}
      <div className="rounded-lg border border-slate-800/70 bg-slate-900/70">
        <ul className="divide-y divide-slate-800/70">
          {toolSummary.map(item => (
            <li key={item.action} className="flex items-center justify-between px-3 py-2">
              <div className="flex items-center gap-2.5">
                <div className="h-5 w-5 rounded bg-slate-700/60 flex items-center justify-center">
                  <svg
                    className="h-3 w-3 text-slate-400"
                    fill="none"
                    stroke="currentColor"
                    viewBox="0 0 24 24"
                  >
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      strokeWidth={2}
                      d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z"
                    />
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      strokeWidth={2}
                      d="M15 12a3 3 0 11-6 0 3 3 0 016 0z"
                    />
                  </svg>
                </div>
                <span className="font-semibold text-slate-100 capitalize">{item.action}</span>
              </div>
              <span className="text-xs text-slate-400">
                {t('liveStream.debugger.tools.runCount', { count: item.count })}
              </span>
            </li>
          ))}
        </ul>
      </div>

      {/* Recent annotations detail list */}
      <div>
        <h4 className="text-xs text-slate-400 uppercase tracking-wide mb-2">
          {t('liveStream.debugger.tools.recentActions', {
            shown: Math.min(5, annotations.length),
            total: annotations.length,
          })}
        </h4>
        <div className="space-y-2 max-h-[200px] overflow-y-auto">
          {annotations
            .slice(-5)
            .reverse()
            .map((annotation, idx) => (
              <div
                key={`${annotation.timestamp}-${idx}`}
                className="p-2 rounded-lg bg-slate-800/30 border border-slate-700/30"
              >
                <div className="flex items-center justify-between">
                  <span className="text-xs text-slate-300 capitalize">
                    {annotation.action || t('liveStream.debugger.tools.actionFallback')}
                  </span>
                  <span className="text-xs text-slate-500">
                    {new Date(annotation.timestamp).toLocaleTimeString()}
                  </span>
                </div>
                {annotation.toolReason && (
                  <p className="text-xs text-slate-400 mt-1 line-clamp-2">
                    {annotation.toolReason}
                  </p>
                )}
              </div>
            ))}
        </div>
      </div>
    </div>
  );
});

/**
 * Frames tab content with 3-image preview grid.
 */
const FramesTab = memo(function FramesTab({ stream }: { stream: LiveStream }) {
  const { t } = useTypedTranslation();
  const frames = stream.frames ?? [];
  const [page, setPage] = useState(0);
  const pageSize = 2; // Show 2 frames at a time as image previews
  const totalPages = Math.ceil(frames.length / pageSize);

  const pageFrames = useMemo(() => {
    const start = page * pageSize;
    return frames.slice(start, start + pageSize);
  }, [frames, page]);

  // Get current URL from stream frames if available (for browser streams)
  const currentUrl = useMemo(() => {
    // Check the latest frame for URL info
    for (let i = frames.length - 1; i >= 0; i--) {
      const frame = frames[i];
      if (frame && 'url' in frame && typeof frame.url === 'string') {
        return frame.url;
      }
    }
    // For browser streams, check windowName which may contain the URL or page title
    if (isBrowserAppId(stream.appId) && stream.windowName) {
      // If windowName looks like a URL, use it
      if (stream.windowName.startsWith('http')) {
        return stream.windowName;
      }
    }
    return null;
  }, [frames, stream.appId, stream.windowName]);

  if (frames.length === 0) {
    return (
      <div className="flex items-center justify-center py-12 text-slate-500 text-sm">
        {t('liveStream.debugger.frames.empty')}
      </div>
    );
  }

  return (
    <div>
      {/* Current URL display */}
      {currentUrl && (
        <div className="mb-4 p-3 rounded-lg bg-slate-800/50 border border-slate-700/50">
          <div className="text-xs text-slate-400 mb-1">
            {t('liveStream.debugger.frames.currentUrl')}
          </div>
          <a
            href={currentUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="text-sm text-sky-400 hover:text-sky-300 font-mono break-all"
            onClick={event => {
              if (openExternalUrl(currentUrl)) {
                event.preventDefault();
              }
            }}
          >
            {currentUrl}
          </a>
        </div>
      )}

      {/* Image previews - 2 at a time */}
      <div className="grid grid-cols-2 gap-2 mb-4">
        {pageFrames.map((frame, idx) => {
          const globalIdx = page * pageSize + idx;
          const frameSrc = 'src' in frame && typeof frame.src === 'string' ? frame.src : null;
          const framePath = 'path' in frame && typeof frame.path === 'string' ? frame.path : null;
          const imageSrc = frameSrc || framePath;

          return (
            <div
              key={`${frame.timestamp}-${globalIdx}`}
              className="relative aspect-video rounded-lg overflow-hidden border border-slate-700/50 bg-slate-900"
            >
              {imageSrc ? (
                <SecureImage
                  src={imageSrc}
                  alt={t('liveStream.debugger.frames.frameAlt', { index: globalIdx + 1 })}
                  className="w-full h-full object-cover"
                />
              ) : (
                <div className="flex items-center justify-center h-full text-slate-600 text-xs">
                  {t('liveStream.debugger.frames.noPreview')}
                </div>
              )}
              <div className="absolute bottom-0 left-0 right-0 px-2 py-1 bg-slate-900/80 text-xs text-slate-300">
                #{globalIdx + 1} · {new Date(frame.timestamp).toLocaleTimeString()}
              </div>
            </div>
          );
        })}
        {/* Fill empty slots if less than 2 frames on current page */}
        {pageFrames.length < 2 &&
          Array.from({ length: 2 - pageFrames.length }).map((_, i) => (
            <div
              key={`empty-${i}`}
              className="aspect-video rounded-lg border border-slate-800/30 bg-slate-900/30"
            />
          ))}
      </div>

      {/* Pagination controls */}
      <div className="flex items-center justify-between pt-3 border-t border-slate-700">
        <span className="text-sm text-slate-400">
          {t('liveStream.debugger.frames.totalCount', { count: frames.length })}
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
            {page + 1} / {Math.max(1, totalPages)}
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
  const { t } = useTypedTranslation();
  const toast = useToast();
  const [launching, setLaunching] = useState(false);

  const handleLaunchProfile = useCallback(async () => {
    if (!browserProfileId) {
      return;
    }
    setLaunching(true);
    try {
      const result = await p1_profileTools.profile(
        {
          profile: 'browser',
          action: 'launch',
          args: {
            profileId: browserProfileId,
            headless: false,
          },
        },
        'UI: Launch browser profile from live stream debugger'
      );

      if (result.success) {
        toast.success(t('liveStream.browserProfileOpening'));
      } else {
        if (
          result.deferred ||
          isDeferredToolExecutionResult({ error: result.error, raw: result.raw })
        ) {
          return;
        }
        toast.error(result.error || t('liveStream.browserProfileFailed'));
      }
    } catch (error) {
      console.error('Failed to open browser profile:', error);
      toast.error(t('liveStream.browserProfileUnreachable'));
    } finally {
      setLaunching(false);
    }
  }, [browserProfileId, toast, t]);

  if (stream.appId !== 'browser') {
    return (
      <div className="rounded-xl border border-slate-800/70 bg-slate-900/70 p-4 text-sm text-slate-300">
        {t('liveStream.debugger.settings.unavailable')}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="rounded-2xl border border-slate-800/70 bg-slate-900/60 p-4">
        <div className="space-y-3">
          <div>
            <h3 className="text-sm font-semibold uppercase tracking-wide text-slate-200">
              {t('liveStream.debugger.settings.manageCredentialsTitle')}
            </h3>
            <p className="mt-1 text-sm text-slate-300">
              {t('liveStream.debugger.settings.manageCredentialsDescription')}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={handleLaunchProfile}
              disabled={!browserProfileId || launching}
              className="inline-flex items-center justify-center rounded-lg border border-sky-500/60 bg-sky-500/10 px-4 py-2 text-sm font-semibold text-sky-100 transition-colors hover:border-sky-400 hover:bg-sky-500/20 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {launching
                ? t('liveStream.debugger.settings.opening')
                : t('liveStream.debugger.settings.openBrowser')}
            </button>
            {browserProfileId ? (
              <span className="text-xs text-slate-400">
                {t('liveStream.debugger.settings.profileIdLabel')}{' '}
                <code className="rounded bg-slate-800 px-1.5 py-0.5 text-[11px] text-slate-200">
                  {browserProfileId}
                </code>
              </span>
            ) : (
              <span className="text-xs text-amber-300">
                {t('liveStream.debugger.settings.missingProfileId')}
              </span>
            )}
          </div>

          <p className="text-xs text-slate-400">
            {t('liveStream.debugger.settings.reuseCookiesHint')}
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
  const { t } = useTypedTranslation();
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
  const isBrowserStream = isBrowserAppId(stream.appId);

  useEffect(() => {
    if (!isBrowserStream && activeTab === 'settings') {
      setActiveTab('overview');
    }
  }, [activeTab, isBrowserStream]);

  return (
    <Dialog
      isOpen={isOpen}
      onClose={onClose}
      title={t('liveStream.debugger.title')}
      maxWidth="md"
      showCloseButton
      zIndex={100005}
    >
      <div className="min-h-[280px]">
        {/* Tabs */}
        <div className="flex items-center justify-between border-b border-slate-700 mb-4">
          <div className="flex">
            <TabButton
              label={t('liveStream.debugger.tabs.overview')}
              isActive={activeTab === 'overview'}
              onClick={() => setActiveTab('overview')}
            />
            <TabButton
              label={t('liveStream.debugger.tabs.tools')}
              isActive={activeTab === 'tools'}
              onClick={() => setActiveTab('tools')}
              count={annotationsCount}
            />
            <TabButton
              label={t('liveStream.debugger.tabs.frames')}
              isActive={activeTab === 'frames'}
              onClick={() => setActiveTab('frames')}
              count={framesCount}
            />
            {isBrowserStream && (
              <TabButton
                label={t('liveStream.debugger.tabs.settings')}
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
              title={t('liveStream.debugger.actions.copyEntireObject')}
            >
              {copied ? (
                <Check className="h-3.5 w-3.5 text-green-400" />
              ) : (
                <Copy className="h-3.5 w-3.5" />
              )}
              <span>
                {copied
                  ? t('liveStream.debugger.actions.copied')
                  : t('liveStream.debugger.actions.copyJson')}
              </span>
            </button>
            <button
              type="button"
              onClick={handleDownload}
              className="flex items-center gap-1.5 px-3 py-1.5 text-xs rounded-lg bg-slate-800 text-slate-300 hover:bg-slate-700 hover:text-slate-100 transition-colors border border-slate-700"
              title={t('liveStream.debugger.actions.downloadJsonTitle')}
            >
              <Download className="h-3.5 w-3.5" />
              <span>{t('common.action.download')}</span>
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
  const { t } = useTypedTranslation();
  const developerModeEnabled = useProviderSettingsStore(state => state.developerModeEnabled);
  const [isOpen, setIsOpen] = useState(false);

  if (!developerModeEnabled) {
    return null;
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setIsOpen(true)}
        className="p-1.5 rounded-md text-slate-400 hover:text-slate-100 hover:bg-slate-800 transition-colors"
        title={t('liveStream.debugger.actions.streamSettings')}
      >
        <MoreVertical className="h-4 w-4" />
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

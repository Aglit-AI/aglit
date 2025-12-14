import { memo, useEffect, useMemo, useState, type ReactNode } from 'react';

import { LiveStream } from '@aglit-ai/types';
import { Loader2, Terminal } from 'lucide-react';

import { TerminalStreamView } from './TerminalStreamView';

export type ClickOverlay = { xPercent: number; yPercent: number };

interface ToolLiveStreamPreviewProps {
  title?: string;
  frameSrc?: string | null;
  overlay?: ClickOverlay | null;
  streamLabel?: string | null;
  streamIcon?: string | null;
  emptyLabel?: string | null;
  className?: string;
  footer?: ReactNode;
  hideHeader?: boolean;
  headerVariant?: 'default' | 'compact';
  /** Max height for the image (e.g. '120px', '8rem'). If set, constrains the preview size. */
  maxHeight?: string;
  /** Stream ID for resolving frames when frameSrc is not provided */
  streamId?: string | null;
  /** Function to resolve stream by ID */
  resolveStreamById?: (id: string) => LiveStream | null;
  /** Function to resolve asset URLs */
  resolveAssetUrl?: (path: string) => string;
}

export const ToolLiveStreamPreview = memo(function ToolLiveStreamPreview({
  title = 'Live Stream Preview',
  frameSrc,
  overlay,
  streamLabel,
  streamIcon,
  emptyLabel: rawEmptyLabel,
  className = '',
  footer,
  hideHeader = false,
  headerVariant = 'default',
  maxHeight,
  streamId,
  resolveStreamById,
  resolveAssetUrl,
}: ToolLiveStreamPreviewProps) {
  // Try to resolve frame from stream if frameSrc not provided
  const resolvedFrame = useMemo(() => {
    if (frameSrc) return { type: 'visual' as const, src: frameSrc, terminalPath: null };
    if (!streamId || !resolveStreamById) return null;

    const stream = resolveStreamById(streamId);
    if (!stream?.frames?.length) return null;

    // Look for visual frame first (most recent)
    for (let i = stream.frames.length - 1; i >= 0; i--) {
      const frame = stream.frames[i];
      if (frame?.type === 'visual' && 'path' in frame && frame.path) {
        const src = resolveAssetUrl ? resolveAssetUrl(frame.path) : frame.path;
        return { type: 'visual' as const, src, terminalPath: null };
      }
    }

    // Check for non-.ansi terminal frames (might be screenshots)
    for (let i = stream.frames.length - 1; i >= 0; i--) {
      const frame = stream.frames[i];
      if ('path' in frame && frame.path && !frame.path.toLowerCase().endsWith('.ansi')) {
        const src = resolveAssetUrl ? resolveAssetUrl(frame.path) : frame.path;
        return { type: 'visual' as const, src, terminalPath: null };
      }
    }

    // Find the most recent terminal frame with .ansi content
    for (let i = stream.frames.length - 1; i >= 0; i--) {
      const frame = stream.frames[i];
      if (frame?.type === 'terminal' && 'path' in frame && frame.path) {
        return { type: 'terminal' as const, src: null, terminalPath: frame.path };
      }
    }

    return null;
  }, [frameSrc, streamId, resolveStreamById, resolveAssetUrl]);

  const effectiveFrameSrc = resolvedFrame?.type === 'visual' ? resolvedFrame.src : null;
  const terminalFramePath = resolvedFrame?.type === 'terminal' ? resolvedFrame.terminalPath : null;

  // Load terminal ANSI content
  const [terminalContent, setTerminalContent] = useState<string | null>(null);
  const [terminalLoading, setTerminalLoading] = useState(false);

  useEffect(() => {
    if (!terminalFramePath) {
      setTerminalContent(null);
      return;
    }

    const url = resolveAssetUrl ? resolveAssetUrl(terminalFramePath) : terminalFramePath;
    if (!url) {
      setTerminalContent(null);
      return;
    }

    setTerminalLoading(true);
    fetch(url)
      .then(res => {
        if (!res.ok) throw new Error(`Failed to load terminal content: ${res.status}`);
        return res.text();
      })
      .then(content => {
        setTerminalContent(content);
        setTerminalLoading(false);
      })
      .catch(err => {
        console.warn('[ToolLiveStreamPreview] Failed to load terminal content:', err);
        setTerminalContent(null);
        setTerminalLoading(false);
      });
  }, [terminalFramePath, resolveAssetUrl]);

  const hasTerminalContent = Boolean(terminalFramePath);

  const emptyLabel =
    typeof rawEmptyLabel === 'string'
      ? rawEmptyLabel
      : rawEmptyLabel === null
        ? null
        : 'No frame available yet';

  const headerClassName =
    headerVariant === 'compact'
      ? 'px-3 py-1.5 text-[10px]'
      : 'px-4 py-2 text-[11px]';
  const streamLabelTextClass = headerVariant === 'compact' ? 'text-[10px]' : 'text-[11px]';

  return (
    <div className={`rounded-xl border border-slate-700/70 bg-slate-900/70 ${className}`}>
      {!hideHeader ? (
        <div
          className={`flex items-center justify-between border-b border-slate-700/60 uppercase tracking-wide text-blue-200/70 ${headerClassName}`}
        >
          <span>{title}</span>
          {streamLabel ? (
            <span
              className={`flex items-center gap-1 normal-case tracking-normal text-slate-300/80 max-w-[60%] truncate ${streamLabelTextClass}`}
            >
              {streamIcon ? (
                <img src={streamIcon} alt="" className="h-3.5 w-3.5 shrink-0 object-contain" />
              ) : null}
              <span className="truncate">{streamLabel}</span>
            </span>
          ) : null}
        </div>
      ) : null}
      <div className="relative bg-slate-950">
        {effectiveFrameSrc ? (
          <div className="relative w-full overflow-hidden bg-black">
            <img
              src={effectiveFrameSrc}
              alt="Live stream preview"
              className="h-auto w-full select-none object-contain"
              style={maxHeight ? { maxHeight } : undefined}
              draggable={false}
            />
            {overlay ? (
              <div
                className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2"
                style={{
                  left: `${overlay.xPercent * 100}%`,
                  top: `${overlay.yPercent * 100}%`,
                }}
              >
                <span className="block h-5 w-5 rounded-full border-2 border-amber-400/80 bg-amber-400/30 shadow-[0_0_12px_rgba(251,191,36,0.65)]" />
                <span className="pointer-events-none absolute inset-0 -m-2 animate-ping rounded-full border border-amber-300/40" />
              </div>
            ) : null}
          </div>
        ) : hasTerminalContent ? (
          <div className="w-full">
            {terminalLoading ? (
              <div className="flex items-center justify-center gap-2 py-8">
                <Loader2 size={16} className="animate-spin text-slate-400" />
                <span className="text-sm text-slate-400">Loading terminal content...</span>
              </div>
            ) : terminalContent ? (
              <div className="h-48 min-h-[12rem]">
                <TerminalStreamView
                  content={terminalContent}
                  variant="compact"
                  title={streamLabel || 'Terminal'}
                  showHeader={!hideHeader}
                  autoScroll={false}
                />
              </div>
            ) : (
              <div className="px-4 py-4">
                <div className="flex items-center gap-2 mb-2">
                  <Terminal size={16} className="text-emerald-400" />
                  <span className="text-sm font-medium text-slate-200">
                    {streamLabel || 'Terminal'}
                  </span>
                </div>
                <p className="text-xs text-slate-400">
                  Terminal stream connected. Content will appear shortly.
                </p>
              </div>
            )}
          </div>
        ) : emptyLabel ? (
          <div className="px-4 py-6 text-center text-sm text-slate-400/80">{emptyLabel}</div>
        ) : null}
      </div>
      {footer ? <div className="border-t border-slate-700/60 px-4 py-2 text-xs">{footer}</div> : null}
    </div>
  );
});

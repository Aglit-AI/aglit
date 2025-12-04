import type { ReactNode } from 'react';

export type ClickOverlay = { xPercent: number; yPercent: number };

interface ToolLiveStreamPreviewProps {
  title?: string;
  frameSrc?: string | null;
  overlay?: ClickOverlay | null;
  streamLabel?: string | null;
  streamIcon?: string | null;
  emptyLabel?: string;
  className?: string;
  footer?: ReactNode;
}

export const ToolLiveStreamPreview = ({
  title = 'Live Stream Preview',
  frameSrc,
  overlay,
  streamLabel,
  streamIcon,
  emptyLabel = 'No frame available yet',
  className = '',
  footer,
}: ToolLiveStreamPreviewProps) => {
  return (
    <div className={`rounded-xl border border-slate-700/70 bg-slate-900/70 ${className}`}>
      <div className="flex items-center justify-between border-b border-slate-700/60 px-4 py-2 text-[11px] uppercase tracking-wide text-blue-200/70">
        <span>{title}</span>
        {streamLabel ? (
          <span className="flex items-center gap-1 text-[11px] normal-case tracking-normal text-slate-300/80 max-w-[60%] truncate">
            {streamIcon ? (
              <img src={streamIcon} alt="" className="h-3.5 w-3.5 shrink-0 object-contain" />
            ) : null}
            <span className="truncate">{streamLabel}</span>
          </span>
        ) : null}
      </div>
      <div className="relative bg-slate-950">
        {frameSrc ? (
          <div className="relative w-full overflow-hidden bg-black">
            <img
              src={frameSrc}
              alt="Live stream preview"
              className="h-auto w-full select-none object-contain"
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
        ) : (
          <div className="px-4 py-6 text-center text-sm text-slate-400/80">{emptyLabel}</div>
        )}
      </div>
      {footer ? <div className="border-t border-slate-700/60 px-4 py-2 text-xs">{footer}</div> : null}
    </div>
  );
};

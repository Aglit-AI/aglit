import type { CSSProperties, ReactNode, Ref } from 'react';

/** Shared visual body for stream cards and cached employee desktop thumbnails. */
export function StreamPreviewThumbnailFrame({
  children,
  label,
  icon,
  selected = false,
  liveControls = false,
  availability,
  className = '',
  style,
  frameRef,
}: {
  children: ReactNode;
  label?: string | null;
  icon?: ReactNode;
  selected?: boolean;
  liveControls?: boolean;
  availability?: 'available' | 'unavailable';
  className?: string;
  style?: CSSProperties;
  frameRef?: Ref<HTMLDivElement>;
}) {
  return (
    <div ref={frameRef} className={`relative inline-flex shrink-0 ${availability === 'unavailable' ? 'grayscale opacity-50' : ''} ${className}`}>
      {availability === 'available' ? (
        <span role="status" aria-label="Live" title="Live" className="pointer-events-none absolute right-2 top-2 z-20 h-2 w-2 rounded-full bg-emerald-400 ring-2 ring-slate-950/70" />
      ) : null}
      {icon || label ? (
        <div className="stream-preview-label pointer-events-none absolute bottom-1.5 right-1 z-20 flex h-6 max-w-[calc(100%-0.5rem)] items-center gap-1.5 rounded-md shadow-sm">
          {icon}
          {label ? (
            <span className="stream-preview-label-text min-w-0 truncate text-[10px] font-semibold leading-none">
              {label}
            </span>
          ) : null}
        </div>
      ) : null}
      <div
        className={`stream-preview-frame relative h-full w-full shrink-0 overflow-hidden rounded-lg border ${
          liveControls ? 'stream-preview-live-controls' : 'pointer-events-none'
        } ${selected ? 'border-sky-400/90' : 'border-slate-700/70'}`}
        style={style}
      >
        {children}
      </div>
    </div>
  );
}

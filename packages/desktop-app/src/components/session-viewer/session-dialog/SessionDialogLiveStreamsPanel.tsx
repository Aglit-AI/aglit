import type { LiveStreamEntry } from '../../../stores/sessionStreamingStore';

type SessionDialogLiveStreamsPanelProps = {
  liveStreams: LiveStreamEntry[];
  variant?: 'sidebar' | 'inline';
};

const STATUS_THEMES: Record<
  NonNullable<LiveStreamEntry['status']>,
  { label: string; classes: string }
> = {
  running: { label: 'Live', classes: 'bg-emerald-500/25 text-emerald-100 border-emerald-400/40' },
  completed: {
    label: 'Completed',
    classes: 'bg-slate-700/40 text-slate-200 border-slate-500/40',
  },
  ended: { label: 'Ended', classes: 'bg-slate-700/40 text-slate-200 border-slate-500/40' },
  error: { label: 'Error', classes: 'bg-rose-500/25 text-rose-100 border-rose-400/40' },
};

const getStatusTheme = (status?: LiveStreamEntry['status']) => {
  if (!status) {
    return STATUS_THEMES.completed;
  }
  return STATUS_THEMES[status] ?? STATUS_THEMES.completed;
};

const renderStreamMedia = (stream: LiveStreamEntry, maxHeightClass: string) => {
  if (stream.media?.kind === 'text') {
    return (
      <pre
        className={`${maxHeightClass} aspect-video w-full overflow-y-auto whitespace-pre-wrap rounded-[18px] bg-slate-950/70 px-4 py-3 text-xs text-slate-200`}
      >
        {stream.media.text}
      </pre>
    );
  }

  if (stream.media?.kind === 'image') {
    return (
      <img
        src={stream.media.src}
        alt={stream.media.label ?? stream.title}
        className={`${maxHeightClass} aspect-video w-full rounded-[18px] border border-slate-800/60 object-cover`}
      />
    );
  }

  if (stream.media?.kind === 'video') {
    return (
      <video
        src={stream.media.src}
        className={`${maxHeightClass} aspect-video w-full rounded-[18px] border border-slate-800/60 object-cover`}
        autoPlay
        muted
        loop
        playsInline
      />
    );
  }

  return (
    <div
      className={`${maxHeightClass} flex w-full items-center justify-center rounded-[18px] border border-dashed border-slate-700/70 bg-slate-950/60 text-xs text-slate-400`}
    >
      Live preview unavailable.
    </div>
  );
};

const StreamCard = ({
  stream,
  variant,
}: {
  stream: LiveStreamEntry;
  variant: 'sidebar' | 'inline';
}) => {
  const statusTheme = getStatusTheme(stream.status);
  const maxHeightClass = variant === 'inline' ? 'max-h-[184px]' : 'max-h-[220px]';
  const containerBase =
    variant === 'inline'
      ? 'min-w-[260px] sm:min-w-[320px]'
      : 'w-full';

  return (
    <div
      className={`${containerBase} group relative overflow-hidden rounded-[22px] border border-slate-800/70 bg-slate-900/80 shadow-[0_28px_60px_rgba(5,18,37,0.45)] backdrop-blur-sm transition-all duration-200 hover:border-slate-500/50`}
    >
      <div className="relative">
        <div className="absolute left-4 top-4 z-20">
          <span
            className={`inline-flex items-center gap-1 rounded-full border px-3 py-1 text-[11px] font-semibold uppercase tracking-wide ${statusTheme.classes}`}
          >
            {statusTheme.label}
          </span>
        </div>
        {renderStreamMedia(stream, `${maxHeightClass}`)}
      </div>
      <div className="flex items-center justify-between gap-2 px-4 py-3">
        <div className="min-w-0">
          <p className="truncate text-sm font-semibold text-slate-100">
            {stream.toolName || stream.title || 'Live Activity'}
          </p>
          <p className="truncate text-xs text-slate-400">
            {stream.streamType === 'browser'
              ? 'Browser stream'
              : stream.streamType === 'terminal'
                ? 'Terminal activity'
                : 'Tool execution'}
          </p>
        </div>
        <span className="flex-shrink-0 rounded-full border border-sky-500/30 bg-sky-500/15 px-3 py-1 text-[10px] uppercase tracking-wide text-sky-200">
          Preview
        </span>
      </div>
    </div>
  );
};

export function SessionDialogLiveStreamsPanel({
  liveStreams,
  variant = 'sidebar',
}: SessionDialogLiveStreamsPanelProps) {
  if (liveStreams.length === 0) {
    return null;
  }

  if (variant === 'inline') {
    return (
      <div className="flex-shrink-0 border-b border-slate-800/60 bg-slate-900/65 px-6 py-4">
        <div className="flex gap-4 overflow-x-auto pb-1 pr-1 [scrollbar-color:#38bdf8_transparent]">
          {liveStreams.map(stream => (
            <StreamCard key={stream.streamId} stream={stream} variant="inline" />
          ))}
        </div>
      </div>
    );
  }

  return (
    <aside className="flex w-full flex-col gap-4 border-t border-slate-800/70 bg-slate-950/45 px-4 py-4">
      {liveStreams.map(stream => (
        <StreamCard key={stream.streamId} stream={stream} variant="sidebar" />
      ))}
    </aside>
  );
}

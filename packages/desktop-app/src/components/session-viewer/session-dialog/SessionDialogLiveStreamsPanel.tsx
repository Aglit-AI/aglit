import type { LiveStreamEntry } from '../../../stores/sessionStreamingStore';

type SessionDialogLiveStreamsPanelProps = {
  liveStreams: LiveStreamEntry[];
};

export function SessionDialogLiveStreamsPanel({ liveStreams }: SessionDialogLiveStreamsPanelProps) {
  return (
    <aside className="flex flex-col border-t border-slate-800/70 bg-slate-950/40 md:border-t-0">
      <div className="flex items-center justify-between border-b border-slate-800/70 px-4 py-3">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-400">
          Live Streams
        </h3>
        <span className="text-xs text-slate-500">
          {liveStreams.length === 0 ? 'Idle' : `${liveStreams.length} active`}
        </span>
      </div>
      <div className="flex-1 space-y-3 overflow-y-auto px-4 py-4">
        {liveStreams.length === 0 ? (
          <div className="rounded-xl border border-slate-800/60 bg-slate-900/70 p-4 text-sm text-slate-400">
            Streams will appear here when the agent opens the browser or terminal.
          </div>
        ) : null}
        {liveStreams.map(stream => (
          <div
            key={stream.streamId}
            className="group rounded-xl border border-slate-800/70 bg-slate-900/70 p-4 transition hover:border-slate-600"
          >
            <div className="mb-2 flex items-center justify-between">
              <h4 className="text-sm font-semibold text-slate-100">{stream.title}</h4>
              <span
                className={`rounded-full px-2 py-0.5 text-[10px] uppercase tracking-wide ${
                  stream.status === 'running'
                    ? 'bg-emerald-500/20 text-emerald-200'
                    : stream.status === 'error'
                      ? 'bg-red-500/20 text-red-200'
                      : 'bg-slate-700/40 text-slate-300'
                }`}
              >
                {stream.status === 'running'
                  ? 'Live'
                  : stream.status === 'error'
                    ? 'Error'
                    : 'Ended'}
              </span>
            </div>
            <StreamPreview stream={stream} />
          </div>
        ))}
      </div>
    </aside>
  );
}

function StreamPreview({ stream }: { stream: LiveStreamEntry }) {
  if (stream.media?.kind === 'text') {
    return (
      <pre className="max-h-40 overflow-y-auto whitespace-pre-wrap text-xs text-slate-200">
        {stream.media.text}
      </pre>
    );
  }

  if (stream.media?.kind === 'image') {
    return (
      <img
        src={stream.media.src}
        alt={stream.media.label ?? stream.title}
        className="max-h-40 w-full rounded-lg border border-slate-800/50 object-contain"
      />
    );
  }

  if (stream.media?.kind === 'video') {
    return (
      <video
        src={stream.media.src}
        className="max-h-40 w-full rounded-lg border border-slate-800/50 object-contain"
        controls
        muted
        loop
      />
    );
  }

  return null;
}

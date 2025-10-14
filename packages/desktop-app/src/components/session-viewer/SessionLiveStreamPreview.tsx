import type { MouseEvent } from 'react';

import { Maximize2, X } from 'lucide-react';

import type { SessionScreenCard } from '../ToolActivityPanel';
import { TerminalStreamView } from '../terminal/TerminalStreamView';

interface LiveStreamPreviewProps {
  stream: SessionScreenCard;
  onOpen?: (streamId?: string) => void;
  onClose?: (streamId?: string) => void;
}

export function SessionLiveStreamPreview({ stream, onOpen, onClose }: LiveStreamPreviewProps) {
  const isVideo = stream.media?.kind === 'video';
  const isText = stream.media?.kind === 'text';
  const isTerminal =
    isText && (stream.media?.format === 'ansi' || stream.kind === 'terminal' || stream.id.includes(':terminal'));
  const textPreview =
    stream.media?.kind === 'text'
      ? stream.media.text.split('\n').slice(-8).join('\n')
      : null;
  const streamKey = stream.streamId ?? stream.id.replace(/^live:/, '');
  const mediaKey = stream.lastUpdatedAt ?? stream.timestamp.getTime();
  const isInteractive = typeof onOpen === 'function';
  const isEnded = stream.status === 'ended' || stream.status === 'error' || stream.status === 'done';

  const handleOpen = () => {
    if (!isInteractive) {
      return;
    }
    onOpen?.(streamKey);
  };

  const handleClose = (event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    onClose?.(streamKey);
  };

  return (
    <div className="relative overflow-hidden rounded-2xl border border-[#2b3038] bg-[#1c1f24] shadow-xl">
      {onClose ? (
        <button
          type="button"
          aria-label="Close live stream"
          onClick={handleClose}
          className="absolute top-3 right-3 z-30 rounded-full border border-slate-600/60 bg-slate-900/80 p-1 text-slate-300 transition hover:bg-slate-800"
        >
          <X size={14} />
        </button>
      ) : null}
      <button
        type="button"
        onClick={handleOpen}
        className={`block w-full focus:outline-none ${
          isInteractive ? 'cursor-pointer' : 'cursor-default'
        }`}
        disabled={!isInteractive}
        aria-label="Open stream preview"
      >
        <div className="relative">
          {isEnded ? (
            <div className="pointer-events-none absolute left-3 top-3 z-20 rounded-full border border-[#facc15]/40 bg-[#facc15]/20 px-2 py-1 text-[10px] font-semibold uppercase tracking-wide text-[#fde68a] shadow-[0_6px_20px_rgba(250,204,21,0.25)]">
              Ended
            </div>
          ) : null}
          {isVideo ? (
            <video
              key={mediaKey}
              className="w-full rounded-2xl border border-slate-800/70 bg-black object-contain"
              src={stream.media?.src}
              autoPlay
              muted
              loop
              playsInline
            >
              <source src={stream.media?.src} type={stream.media?.mimeType} />
              Your browser does not support live video playback.
            </video>
          ) : isTerminal ? (
            <TerminalStreamView
              content={stream.media?.kind === 'text' ? stream.media.text : ''}
              className="h-40"
              autoScroll={false}
              variant="preview"
              title="Terminal Stream"
            />
          ) : stream.media?.kind === 'image' ? (
            <img
              key={mediaKey}
              src={stream.media.src}
              alt={stream.media.label ?? 'Browser stream preview'}
              className="w-full rounded-2xl border border-slate-800/70 bg-slate-950 object-contain"
            />
          ) : isText ? (
            <div className="h-48 w-full overflow-hidden rounded-2xl border border-[#2b3038] bg-[#1c1f24] p-3 text-left">
              <pre className="h-full w-full overflow-hidden text-xs text-slate-200">
                <code>{textPreview}</code>
              </pre>
            </div>
          ) : (
            <div className="flex h-48 w-full items-center justify-center rounded-2xl border border-dashed border-slate-700 bg-slate-950/80 text-sm text-slate-400">
              Live preview unavailable.
            </div>
          )}
          {isInteractive ? (
            <div className="absolute bottom-3 right-3 z-20 rounded-full bg-[#1f2937]/95 px-3 py-1 text-[11px] font-semibold uppercase tracking-wide text-slate-100 shadow-[0_10px_28px_rgba(9,12,18,0.6)] backdrop-blur-sm">
              <span className="inline-flex items-center gap-2">
                <Maximize2 size={12} className="text-slate-200" />
                {isTerminal ? 'Open Terminal Stream' : 'Open Browser Stream'}
              </span>
            </div>
          ) : null}
        </div>
      </button>
    </div>
  );
}

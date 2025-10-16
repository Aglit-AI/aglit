import { useEffect, useState, type MouseEvent } from 'react';

import { Maximize2, X } from 'lucide-react';

import type { SessionScreenCard } from '../../ToolActivityPanel';
import { TerminalStreamView } from './TerminalStreamView';

interface LiveStreamPreviewProps {
  stream: SessionScreenCard;
  onOpen?: (streamId?: string) => void;
  onClose?: (streamId?: string) => void;
  onMinimize?: (streamId?: string) => void;
  appearance?: 'default' | 'compact';
}

export function SessionLiveStreamPreview({ stream, onOpen, onClose, onMinimize, appearance = 'default' }: LiveStreamPreviewProps) {
  const media = stream.media;
  const videoMedia = media?.kind === 'video' ? media : null;
  const imageMedia = media?.kind === 'image' ? media : null;
  const textMedia = media?.kind === 'text' ? media : null;
  const isVideo = Boolean(videoMedia);
  const isText = Boolean(textMedia);
  const isTerminal =
    isText && (textMedia?.format === 'ansi' || stream.kind === 'terminal' || stream.id.includes(':terminal'));
  const textPreview = textMedia ? textMedia.text.split('\n').slice(-8).join('\n') : null;
  const streamKey = stream.streamId ?? stream.id.replace(/^live:/, '');
  const mediaKey = stream.lastUpdatedAt ?? stream.timestamp.getTime();
  const isInteractive = typeof onOpen === 'function';

  const handleOpen = (event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    if (!isInteractive) {
      return;
    }
    onOpen?.(streamKey);
  };

  const handleClose = (event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    onClose?.(streamKey);
  };

  const handleMinimize = (event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    onMinimize?.(streamKey);
  };

  const [isEntering, setIsEntering] = useState(false);

  useEffect(() => {
    const frame = requestAnimationFrame(() => setIsEntering(true));
    return () => cancelAnimationFrame(frame);
  }, []);

  const rootClasses = appearance === 'compact'
    ? 'relative overflow-hidden rounded-xl border border-slate-800/70 bg-slate-950/85 shadow-[0_20px_40px_rgba(8,15,28,0.5)] backdrop-blur-2xl'
    : 'relative overflow-hidden rounded-2xl border border-[#2b3038] bg-[#1c1f24] shadow-xl';
  const previewHeightClass = appearance === 'compact' ? 'h-[200px] min-h-[200px] max-h-[200px]' : '';

  return (
    <div
      className={`${rootClasses} transition-all duration-300 ease-out transform ${
        isEntering ? 'opacity-100 translate-y-0 scale-100' : 'opacity-0 translate-y-2 scale-[0.98]'
      }`}
    >
      <div className="relative">
        {isTerminal ? (
          <div
            className={`w-full overflow-hidden rounded-2xl border border-slate-800/70 bg-slate-950 ${previewHeightClass}`}
          >
            <div className="flex items-center justify-between border-b border-slate-800/80 bg-slate-900/80 px-3 py-2">
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  aria-label="Close stream"
                  onClick={handleClose}
                  className="h-2.5 w-2.5 rounded-full bg-[#ff5f56] transition-transform hover:scale-110 active:scale-95"
                  title="Close"
                />
                <button
                  type="button"
                  aria-label="Minimize stream"
                  onClick={handleMinimize}
                  className="h-2.5 w-2.5 rounded-full bg-[#ffbd2e] transition-transform hover:scale-110 active:scale-95"
                  title="Minimize"
                />
                <button
                  type="button"
                  aria-label="Expand stream"
                  onClick={handleOpen}
                  className="h-2.5 w-2.5 rounded-full bg-[#27c93f] transition-transform hover:scale-110 active:scale-95"
                  title="Expand"
                />
                <span className="ml-3 text-xs font-medium uppercase tracking-[0.18em] text-slate-200">
                  {stream.title} Stream
                </span>
              </div>
              <span className="text-[10px] font-semibold uppercase tracking-[0.18em] text-slate-400">
                Live
              </span>
            </div>
            <TerminalStreamView
              content={textMedia ? textMedia.text : ''}
              className="h-full w-full"
              autoScroll={false}
              variant="compact"
              title="Terminal Stream"
              showHeader={false}
            />
          </div>
        ) : (
          <div className={`w-full overflow-hidden rounded-2xl border border-slate-800/70 bg-slate-950 ${previewHeightClass}`}>
            <div className="flex items-center justify-between border-b border-slate-800/80 bg-slate-900/80 px-3 py-2">
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  aria-label="Close stream"
                  onClick={handleClose}
                  className="h-2.5 w-2.5 rounded-full bg-[#ff5f56] transition-transform hover:scale-110 active:scale-95"
                  title="Close"
                />
                <button
                  type="button"
                  aria-label="Minimize stream"
                  onClick={handleMinimize}
                  className="h-2.5 w-2.5 rounded-full bg-[#ffbd2e] transition-transform hover:scale-110 active:scale-95"
                  title="Minimize"
                />
                <button
                  type="button"
                  aria-label="Expand stream"
                  onClick={handleOpen}
                  className="h-2.5 w-2.5 rounded-full bg-[#27c93f] transition-transform hover:scale-110 active:scale-95"
                  title="Expand"
                />
                <span className="ml-3 text-xs font-medium uppercase tracking-[0.18em] text-slate-200">
                  {stream.title} Stream
                </span>
              </div>
              <span className="text-[10px] font-semibold uppercase tracking-[0.18em] text-slate-400">
                Live
              </span>
            </div>
            <div className="h-full w-full overflow-hidden">
              {videoMedia ? (
                <video
                  key={mediaKey}
                  className="h-full w-full object-cover"
                  src={videoMedia.src}
                  autoPlay
                  muted
                  loop
                  playsInline
                >
                  <source src={videoMedia.src} type={videoMedia.mimeType} />
                  Your browser does not support live video playback.
                </video>
              ) : imageMedia ? (
                <img
                  key={mediaKey}
                  src={imageMedia.src}
                  alt={imageMedia.label ?? 'Browser stream preview'}
                  className="h-full w-full object-cover"
                />
              ) : isText ? (
                <div className="h-full w-full overflow-hidden p-3 text-left">
                  <pre className="h-full w-full overflow-hidden text-xs text-slate-200">
                    <code>{textPreview}</code>
                  </pre>
                </div>
              ) : (
                <div className="flex h-full w-full items-center justify-center bg-slate-950/80 text-[13px] text-slate-400">
                  Live preview unavailable.
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

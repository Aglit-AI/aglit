import { Dialog } from '../Dialog';
import { TerminalStreamView } from '../terminal/TerminalStreamView';
import type { SessionScreenCard } from '../ToolActivityPanel';
import { Notebook } from 'lucide-react';
import { useSessionStreamingStore } from '../../stores/sessionStreamingStore';

interface SessionViewerLiveStreamModalProps {
  isOpen: boolean;
  modalStream: SessionScreenCard | null;
  onClose: () => void;
  formatRelativeTime: (value: number | Date) => string;
}

export function SessionViewerLiveStreamModal({
  isOpen,
  modalStream,
  onClose,
  formatRelativeTime,
}: SessionViewerLiveStreamModalProps) {
  return (
    <Dialog
      isOpen={isOpen && Boolean(modalStream)}
      onClose={onClose}
      title={modalStream?.title ?? 'Live Stream'}
      maxWidth="6xl"
      className="max-h-[90vh] flex flex-col"
    >
      {modalStream ? (
        <div className="flex flex-col gap-4">
          <div className="rounded-2xl border border-[#2b3038] bg-[#1c1f24] p-4 shadow-[0_30px_60px_rgba(0,0,0,0.45)]">
            {modalStream.media?.kind === 'video' ? (
              <video
                key={modalStream.lastUpdatedAt ?? modalStream.timestamp.getTime()}
                className="w-full max-h-[70vh] rounded-xl border border-[#2b3038] bg-black"
                src={modalStream.media.src}
                autoPlay
                muted
                loop
                controls
                playsInline
              >
                <source src={modalStream.media.src} type={modalStream.media.mimeType} />
                Your browser does not support video playback.
              </video>
            ) : modalStream.media?.kind === 'image' ? (
              <img
                key={modalStream.lastUpdatedAt ?? modalStream.timestamp.getTime()}
                src={modalStream.media.src}
                alt={modalStream.media.label ?? modalStream.title}
                className="w-full max-h-[70vh] rounded-xl border border-[#2b3038] bg-[#0f1114] object-contain"
              />
            ) : modalStream.media?.kind === 'text' && modalStream.media?.format === 'ansi' ? (
              <TerminalStreamView
                content={modalStream.media.text}
                className="h-[70vh]"
                variant="full"
                title={modalStream.title ?? 'Terminal Stream'}
              />
            ) : modalStream.media?.kind === 'text' ? (
              <div className="max-h-[70vh] overflow-auto rounded-xl border border-[#2b3038] bg-[#0f1114] p-4">
                <pre className="whitespace-pre-wrap text-sm leading-relaxed text-slate-100">
                  <code>{modalStream.media.text}</code>
                </pre>
              </div>
            ) : (
              <div className="flex h-64 items-center justify-center rounded-xl border border-dashed border-slate-700 bg-slate-900/70 text-sm text-slate-400">
                Stream preview is not available.
              </div>
            )}
          </div>
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>{modalStream.description ?? 'Live stream preview.'}</span>
            {modalStream.lastUpdatedAt ? (
              <span>Updated {formatRelativeTime(modalStream.lastUpdatedAt)}</span>
            ) : null}
          </div>
        </div>
      ) : (
        <div className="text-sm text-slate-300">Stream not available.</div>
      )}
    </Dialog>
  );
}

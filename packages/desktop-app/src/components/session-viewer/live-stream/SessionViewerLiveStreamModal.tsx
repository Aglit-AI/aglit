import { useCallback, useMemo } from 'react';

import { Globe } from 'lucide-react';

import { usePageStore } from '../../../stores/pageStore';
import { useSessionStreamingStore } from '../../../stores/sessionStreamingStore';
import { Dialog } from '../../Dialog';
import { TerminalStreamView } from '../../terminal/TerminalStreamView';
import type { SessionScreenCard } from '../../ToolActivityPanel';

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
  const liveStreams = useSessionStreamingStore(state => state.liveStreams);
  const markActive = useSessionStreamingStore(state => state.markActive);
  const setCurrentView = usePageStore(state => state.setCurrentView);

  const normalizedStreamId = useMemo(() => {
    if (!modalStream) return null;
    return modalStream.streamId ?? modalStream.id.replace(/^live:/, '');
  }, [modalStream]);

  const owningSessionId = useMemo(() => {
    if (!normalizedStreamId) {
      return null;
    }
    for (const [sessionId, streams] of Object.entries(liveStreams)) {
      if (streams && streams[normalizedStreamId]) {
        return sessionId;
      }
    }
    return null;
  }, [liveStreams, normalizedStreamId]);

  const handleFocusBrowser = useCallback(() => {
    if (!modalStream || modalStream.kind !== 'browser' || !normalizedStreamId) {
      return;
    }

    if (owningSessionId) {
      markActive(owningSessionId, {
        streamId: normalizedStreamId,
        lastActivity: Date.now(),
      });
    }

    onClose();
    setCurrentView('browser');
  }, [markActive, modalStream, normalizedStreamId, onClose, owningSessionId, setCurrentView]);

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
          {modalStream.kind === 'browser' ? (
            <div className="flex justify-end">
              <button
                type="button"
                onClick={handleFocusBrowser}
                disabled={!owningSessionId}
                className="inline-flex items-center gap-2 rounded-full border border-slate-600/60 bg-slate-800/70 px-3 py-1.5 text-xs font-semibold text-blue-100 shadow-sm transition hover:bg-slate-800/80 disabled:cursor-not-allowed disabled:opacity-60"
              >
                <Globe size={14} className="text-blue-200" />
                View Live Browser
              </button>
            </div>
          ) : null}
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

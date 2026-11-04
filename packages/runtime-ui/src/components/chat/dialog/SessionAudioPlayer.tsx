import { AudioLiveStreamPreview } from '../live-stream/AudioLiveStreamPreview';
import type { SessionAudioPlayback } from './useSessionAudioPlayback';

export function SessionAudioPlayer({ playback, onDismiss }: {
  playback: SessionAudioPlayback;
  onDismiss: () => void;
}) {
  return (
    <section aria-label="Audio playback" className="mb-2 min-w-0">
      <div className="mb-1 flex justify-end">
        <button type="button" onClick={onDismiss} className="text-[10px] text-muted-foreground">
          Close audio player
        </button>
      </div>
      <AudioLiveStreamPreview key={playback.id} src={playback.src} title={playback.title} autoPlay compact />
    </section>
  );
}

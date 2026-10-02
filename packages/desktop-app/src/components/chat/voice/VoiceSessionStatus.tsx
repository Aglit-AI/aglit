import type { VoiceSessionState } from '../../../stores/voiceSessionStoreShared';

type Props = {
  state: Pick<VoiceSessionState, 'voiceError' | 'isTTSPlaying' | 'recordingState'>;
  onStop: () => void;
};

export function VoiceSessionStatus({ state, onStop }: Props) {
  const status = state.voiceError
    ? 'Voice interrupted. Stop and try again.'
    : state.isTTSPlaying
      ? 'Speaking'
      : state.recordingState === 'recording'
        ? 'Listening'
        : state.recordingState === 'processing'
          ? 'Thinking'
          : 'Connecting voice…';

  return (
    <div
      role={state.voiceError ? 'alert' : 'status'}
      aria-live={state.voiceError ? 'assertive' : 'polite'}
      className="flex min-h-10 items-center justify-between gap-3 rounded-xl border border-[var(--aglit-theme-border)] px-3 py-2 text-sm"
    >
      <span className={state.voiceError ? 'text-red-500' : ''}>{status}</span>
      <button
        type="button"
        onClick={onStop}
        className="min-h-9 rounded-lg px-3 font-medium hover:bg-black/5"
        aria-label="Stop voice"
      >
        Stop
      </button>
    </div>
  );
}

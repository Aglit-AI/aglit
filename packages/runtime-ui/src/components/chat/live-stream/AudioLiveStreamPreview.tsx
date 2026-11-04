import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Pause, Play } from "lucide-react";

import { SecureAudio } from "../../shared/SecureMedia";

const AUDIO_WAVE_BAR_HEIGHTS = [7, 12, 9, 16, 10, 14, 8, 17, 11, 13, 9, 15];

function formatAudioClock(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) {
    return "0:00";
  }
  const whole = Math.floor(seconds);
  const mins = Math.floor(whole / 60);
  const secs = whole % 60;
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

interface AudioLiveStreamPreviewProps {
  src: string;
  title?: string;
  compact?: boolean;
  autoPlay?: boolean;
}

export const AudioLiveStreamPreview = memo(function AudioLiveStreamPreview({
  src,
  title,
  compact = false,
  autoPlay = false,
}: AudioLiveStreamPreviewProps) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [readySrc, setReadySrc] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setIsPlaying(false);
    setCurrentTime(0);
    setDuration(0);
    setError(null);
  }, [src]);

  const togglePlay = useCallback(() => {
    const audio = audioRef.current;
    if (!audio) {
      return;
    }
    if (audio.paused) {
      setError(null);
      void audio.play().catch(() => {
        setIsPlaying(false);
        setError("Unable to play this audio. Tap Play to retry.");
      });
    } else {
      audio.pause();
    }
  }, []);

  useEffect(() => {
    if (!autoPlay || readySrc !== src || !audioRef.current) return;
    const audio = audioRef.current;
    void audio.play().catch(() => {
      setIsPlaying(false);
      setError("Tap Play to listen to this audio.");
    });
    return () => audio.pause();
  }, [autoPlay, readySrc, src]);

  const progressPercent = useMemo(() => {
    if (!Number.isFinite(duration) || duration <= 0) {
      return 0;
    }
    return Math.max(0, Math.min(100, (currentTime / duration) * 100));
  }, [currentTime, duration]);

  return (
    <div className="w-full rounded-xl border border-emerald-300/20 bg-gradient-to-br from-slate-900/90 to-emerald-950/50 p-3">
      <SecureAudio
        ref={audioRef}
        src={src}
        preload="metadata"
        onSignedUrlReady={() => setReadySrc(src)}
        onError={() => {
          setIsPlaying(false);
          setError(
            "This audio could not be loaded. Check the file format or try again.",
          );
        }}
        className="hidden"
        onPlay={() => setIsPlaying(true)}
        onPause={() => setIsPlaying(false)}
        onEnded={() => setIsPlaying(false)}
        onLoadedMetadata={(event) => {
          const media = event.currentTarget;
          setDuration(Number.isFinite(media.duration) ? media.duration : 0);
          setReadySrc(src);
        }}
        onTimeUpdate={(event) => {
          setCurrentTime(event.currentTarget.currentTime || 0);
        }}
      />

      {error ? (
        <p role="alert" className="mb-2 text-[10px] text-red-200">
          {error}
        </p>
      ) : null}
      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={togglePlay}
          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-emerald-300/45 bg-emerald-400/12 text-emerald-200 transition hover:bg-emerald-400/20 disabled:cursor-not-allowed disabled:opacity-50"
          disabled={readySrc !== src}
          aria-label={isPlaying ? "Pause audio preview" : "Play audio preview"}
          title={isPlaying ? "Pause" : "Play"}
        >
          {isPlaying ? (
            <Pause className="h-4 w-4" />
          ) : (
            <Play className="h-4 w-4 ml-0.5" />
          )}
        </button>

        <div className="min-w-0 flex-1">
          <div className="mb-1 text-[11px] font-medium text-emerald-100/90 truncate">
            {title || "Audio Preview"}
          </div>
          <div className="mb-2 flex h-7 items-end gap-1">
            {AUDIO_WAVE_BAR_HEIGHTS.map((baseHeight, index) => (
              <span
                key={`audio-wave-${index}`}
                className={`w-1 rounded-sm bg-emerald-300/90 ${
                  isPlaying ? "animate-pulse opacity-100" : "opacity-40"
                }`}
                style={{
                  height: `${compact ? Math.max(5, baseHeight - 2) : baseHeight}px`,
                  animationDelay: `${index * 90}ms`,
                }}
              />
            ))}
          </div>
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/10">
            <div
              className="h-full rounded-full bg-emerald-300/80 transition-[width] duration-200"
              style={{ width: `${progressPercent}%` }}
            />
          </div>
          <div className="mt-1 flex items-center justify-between text-[10px] text-slate-300/80">
            <span>{formatAudioClock(currentTime)}</span>
            <span>{formatAudioClock(duration)}</span>
          </div>
        </div>
      </div>
    </div>
  );
});

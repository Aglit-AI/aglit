import { useEffect, useMemo, useRef, useState } from 'react';

import { ChevronDown, Mic, MicOff } from 'lucide-react';

type RecordingLikeState = 'idle' | 'recording' | 'connecting' | 'processing' | 'starting' | 'error';

interface VoiceMicControlProps {
  isVoiceMode: boolean;
  isMicMuted: boolean;
  recordingState: RecordingLikeState;
  micAudioLevel: number;
  isWakeWordListening?: boolean;
  isApprovalListening?: boolean;
  selectedAudioDeviceId?: string;
  onSelectDevice: (deviceId: string) => void;
  onToggle: () => void;
  /** When true, enumerate audio devices and show the dropdown */
  enableDeviceMenu?: boolean;
  className?: string;
}

export function VoiceMicControl({
  isVoiceMode,
  isMicMuted,
  recordingState,
  micAudioLevel,
  isWakeWordListening = false,
  isApprovalListening = false,
  selectedAudioDeviceId,
  onSelectDevice,
  onToggle,
  enableDeviceMenu = false,
  className,
}: VoiceMicControlProps) {
  if (!isVoiceMode) return null;

  const [showAudioDeviceMenu, setShowAudioDeviceMenu] = useState(false);
  const [audioDevices, setAudioDevices] = useState<Array<{ deviceId: string; label: string }>>([]);
  const audioDeviceMenuRef = useRef<HTMLDivElement>(null);
  const headerMicButtonRef = useRef<HTMLButtonElement>(null);

  const loadAudioDevices = useMemo(
    () => async () => {
      try {
        await navigator.mediaDevices.getUserMedia({ audio: true }).then(stream => {
          stream.getTracks().forEach(track => track.stop());
        });
        const allDevices = await navigator.mediaDevices.enumerateDevices();
        const audioInputs = allDevices
          .filter(d => d.kind === 'audioinput')
          .map(d => ({
            deviceId: d.deviceId,
            label: d.label || `Microphone ${d.deviceId.substring(0, 8)}`,
          }));
        setAudioDevices(audioInputs);
      } catch (error) {
        console.error('Failed to enumerate audio devices:', error);
      }
    },
    []
  );

  useEffect(() => {
    if (!showAudioDeviceMenu) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (
        audioDeviceMenuRef.current &&
        !audioDeviceMenuRef.current.contains(e.target as Node) &&
        headerMicButtonRef.current &&
        !headerMicButtonRef.current.contains(e.target as Node)
      ) {
        setShowAudioDeviceMenu(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [showAudioDeviceMenu]);

  useEffect(() => {
    if (!enableDeviceMenu) return;
    void loadAudioDevices();
  }, [enableDeviceMenu, loadAudioDevices]);

  const selectedDeviceLabel = useMemo(
    () => audioDevices.find(d => d.deviceId === selectedAudioDeviceId)?.label,
    [audioDevices, selectedAudioDeviceId]
  );

  const micStatus = isMicMuted
    ? 'Unmute microphone'
    : recordingState === 'recording'
      ? 'Mute microphone'
      : recordingState === 'connecting'
        ? 'Connecting...'
        : 'Unmute microphone';
  const tooltip = selectedDeviceLabel ? `${micStatus}\n🎤 ${selectedDeviceLabel}` : micStatus;
  const isRecording = recordingState === 'recording' && !isMicMuted;
  const isActiveListening = isRecording && (!isWakeWordListening || isApprovalListening);
  const audioIntensity = Math.min(1, micAudioLevel * 3); // Amplify for visibility
  const glowOpacity = isActiveListening ? 0.2 + audioIntensity * 0.4 : 0;
  const iconScale = isActiveListening ? 1 + audioIntensity * 0.2 : 1;
  const MicIcon = isMicMuted ? MicOff : Mic;

  return (
    <div className={`relative ${className ?? ''}`}>
      <button
        ref={headerMicButtonRef}
        type="button"
        className={`p-1.5 rounded-lg transition-colors flex items-center gap-1 ${
          isMicMuted
            ? 'bg-red-500/20 text-red-400 hover:bg-red-500/30'
            : recordingState === 'connecting'
              ? 'bg-yellow-500/20 text-yellow-400 animate-pulse'
              : isActiveListening
              ? 'text-green-400 hover:bg-green-500/30'
                : 'bg-slate-700/50 text-slate-300 hover:bg-sky-500/20 hover:text-sky-200'
        }`}
        style={{
          backgroundColor: isMicMuted
            ? 'rgba(239, 68, 68, 0.2)'
            : isActiveListening
              ? `rgba(34, 197, 94, ${glowOpacity})`
              : undefined,
          boxShadow:
            isActiveListening && audioIntensity > 0.1
              ? `0 0 ${8 + audioIntensity * 12}px rgba(34, 197, 94, ${audioIntensity * 0.6})`
              : undefined,
        }}
        title={tooltip}
        aria-label={tooltip}
        onClick={() => {
          onToggle();
          if (enableDeviceMenu) {
            void loadAudioDevices();
          }
        }}
      >
        <MicIcon
          size={14}
          className="transition-transform"
          style={{ transform: `scale(${iconScale})`, transition: 'transform 80ms' }}
        />
        {enableDeviceMenu ? (
          <ChevronDown
            size={12}
            className="text-slate-500 hover:text-slate-300"
            onClick={e => {
              e.stopPropagation();
              void loadAudioDevices();
              setShowAudioDeviceMenu(prev => !prev);
            }}
          />
        ) : null}
      </button>

      {enableDeviceMenu && showAudioDeviceMenu ? (
        <div
          ref={audioDeviceMenuRef}
          className="absolute top-full right-0 mt-1 w-56 rounded-lg border border-slate-700/70 bg-slate-800/95 shadow-xl z-50 py-1 max-h-48 overflow-y-auto"
        >
          <div className="px-3 py-1.5 text-xs font-medium text-slate-400 border-b border-slate-700">
            Select Microphone
          </div>
          {audioDevices.length === 0 ? (
            <div className="px-3 py-2 text-sm text-slate-500">No devices found</div>
          ) : (
            audioDevices.map(device => {
              const isSelected = device.deviceId === selectedAudioDeviceId;
              const isVirtual = /virtual|sync|loopback|blackhole|aggregate/i.test(device.label);
              return (
                <button
                  key={device.deviceId}
                  type="button"
                  onClick={() => {
                    onSelectDevice(device.deviceId);
                    setShowAudioDeviceMenu(false);
                  }}
                  className={`w-full px-3 py-2 text-left text-sm transition-colors flex items-center gap-2 ${
                    isSelected
                      ? 'bg-green-500/20 text-green-300'
                      : 'text-slate-300 hover:bg-slate-700'
                  }`}
                >
                  <span
                    className={`w-2 h-2 rounded-full ${isSelected ? 'bg-green-400' : 'bg-transparent'}`}
                  />
                  <span className="truncate flex-1">{device.label}</span>
                  {isVirtual ? (
                    <span className="text-xs text-amber-400/70 shrink-0">virtual</span>
                  ) : null}
                </button>
              );
            })
          )}
        </div>
      ) : null}
    </div>
  );
}

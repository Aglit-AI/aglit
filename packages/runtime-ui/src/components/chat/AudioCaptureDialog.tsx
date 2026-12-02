import { useTypedTranslation } from '../../i18n';

import { type ChangeEvent, memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { Loader2, Mic, Square } from 'lucide-react';

import { Dialog } from '../Dialog';

export interface CapturedAudioClip {
  file: File;
  deviceId?: string;
  deviceLabel?: string;
}

interface AudioCaptureDialogProps {
  isOpen: boolean;
  onClose: () => void;
  onAudioCaptured: (clip: CapturedAudioClip) => void;
}

const resolveMicrophoneErrorKey = (
  error: unknown
):
  | 'chat.microphonePermissionDenied'
  | 'chat.microphoneNotAvailable'
  | 'chat.failedToStartMicrophone' => {
  if (
    error instanceof DOMException &&
    (error.name === 'NotAllowedError' || error.name === 'PermissionDeniedError')
  ) {
    return 'chat.microphonePermissionDenied';
  }
  if (error instanceof DOMException && error.name === 'NotFoundError') {
    return 'chat.microphoneNotAvailable';
  }
  return 'chat.failedToStartMicrophone';
};

const pickAudioMimeType = (): { mimeType: string; extension: string } => {
  const supports = (mimeType: string) => {
    try {
      return typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(mimeType);
    } catch {
      return false;
    }
  };

  // Prefer Opus (small) when available.
  const candidates: Array<{ mimeType: string; extension: string }> = [
    { mimeType: 'audio/webm;codecs=opus', extension: 'webm' },
    { mimeType: 'audio/webm', extension: 'webm' },
    { mimeType: 'audio/ogg;codecs=opus', extension: 'ogg' },
    { mimeType: 'audio/ogg', extension: 'ogg' },
    // Safari commonly supports mp4 container for MediaRecorder.
    { mimeType: 'audio/mp4', extension: 'm4a' },
  ];

  for (const candidate of candidates) {
    if (supports(candidate.mimeType)) {
      return candidate;
    }
  }

  // Let the browser pick; assume webm for naming.
  return { mimeType: '', extension: 'webm' };
};

export const AudioCaptureDialog = memo(function AudioCaptureDialog({
  isOpen,
  onClose,
  onAudioCaptured,
}: AudioCaptureDialogProps) {
  const { t } = useTypedTranslation();
  const streamRef = useRef<MediaStream | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const startedAtRef = useRef<number | null>(null);

  const [microphones, setMicrophones] = useState<MediaDeviceInfo[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState<string>('');
  const [isRequesting, setIsRequesting] = useState(false);
  const [isRecording, setIsRecording] = useState(false);
  const [durationMs, setDurationMs] = useState(0);
  const [error, setError] = useState<string | null>(null);

  const stopStream = useCallback(() => {
    const stream = streamRef.current;
    if (stream) {
      stream.getTracks().forEach(track => track.stop());
      streamRef.current = null;
    }
  }, []);

  const refreshMicrophones = useCallback(async (): Promise<MediaDeviceInfo[]> => {
    if (!navigator.mediaDevices?.enumerateDevices) {
      return [];
    }
    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices.filter(device => device.kind === 'audioinput');
  }, []);

  const cleanupRecording = useCallback(() => {
    try {
      mediaRecorderRef.current?.stop();
    } catch {
      // ignore
    }
    mediaRecorderRef.current = null;
    chunksRef.current = [];
    startedAtRef.current = null;
    setIsRecording(false);
    setDurationMs(0);
    stopStream();
  }, [stopStream]);

  useEffect(() => {
    if (!isOpen) {
      setError(null);
      cleanupRecording();
      return;
    }

    // Populate device list (labels may be blank until permissions are granted).
    void refreshMicrophones()
      .then(devices => {
        setMicrophones(devices);
        if (!selectedDeviceId && devices[0]?.deviceId) {
          setSelectedDeviceId(devices[0].deviceId);
        }
      })
      .catch(() => {
        setMicrophones([]);
      });

    return () => {
      cleanupRecording();
    };
  }, [isOpen]);

  useEffect(() => {
    if (!isRecording) return;
    const id = window.setInterval(() => {
      const startedAt = startedAtRef.current;
      if (!startedAt) return;
      setDurationMs(Date.now() - startedAt);
    }, 200);
    return () => window.clearInterval(id);
  }, [isRecording]);

  const selectedDevice = useMemo(
    () => microphones.find(device => device.deviceId === selectedDeviceId),
    [microphones, selectedDeviceId]
  );

  const handleDeviceChange = (event: ChangeEvent<HTMLSelectElement>) => {
    setSelectedDeviceId(event.target.value);
  };

  const handleStart = useCallback(async () => {
    if (!navigator.mediaDevices?.getUserMedia) {
      setError(t('chat.microphoneNotAvailable'));
      return;
    }
    if (typeof MediaRecorder === 'undefined') {
      setError(t('chat.microphoneNotAvailable'));
      return;
    }
    if (isRecording || isRequesting) return;

    setIsRequesting(true);
    setError(null);
    chunksRef.current = [];

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: selectedDeviceId ? { deviceId: { exact: selectedDeviceId } } : true,
        video: false,
      });
      streamRef.current = stream;

      const { mimeType } = pickAudioMimeType();
      const recorder =
        mimeType && mimeType.trim().length > 0
          ? new MediaRecorder(stream, { mimeType })
          : new MediaRecorder(stream);

      recorder.ondataavailable = event => {
        if (event.data && event.data.size > 0) {
          chunksRef.current.push(event.data);
        }
      };

      recorder.onstop = () => {
        // Stream will be stopped by stop handler; keep onstop minimal.
      };

      mediaRecorderRef.current = recorder;
      startedAtRef.current = Date.now();
      setDurationMs(0);
      setIsRecording(true);
      recorder.start();

      // Refresh devices now that permission is granted (labels become available).
      const devices = await refreshMicrophones();
      setMicrophones(devices);
    } catch (err) {
      setError(t(resolveMicrophoneErrorKey(err)));
      cleanupRecording();
    } finally {
      setIsRequesting(false);
    }
  }, [cleanupRecording, isRecording, isRequesting, refreshMicrophones, selectedDeviceId, t]);

  const handleStopAndAttach = useCallback(async () => {
    const recorder = mediaRecorderRef.current;
    if (!recorder || !isRecording) {
      return;
    }

    try {
      await new Promise<void>(resolve => {
        const onStop = () => resolve();
        recorder.addEventListener('stop', onStop, { once: true });
        try {
          recorder.stop();
        } catch {
          resolve();
        }
      });

      const { mimeType } = pickAudioMimeType();
      const blobType = recorder.mimeType || mimeType || 'audio/webm';
      const extension = blobType.includes('ogg')
        ? 'ogg'
        : blobType.includes('mp4')
          ? 'm4a'
          : 'webm';
      const blob = new Blob(chunksRef.current, { type: blobType });

      const timestamp = Date.now();
      const filename = `audio-capture-${timestamp}.${extension}`;
      const file = new File([blob], filename, { type: blobType });

      onAudioCaptured({
        file,
        ...(selectedDeviceId ? { deviceId: selectedDeviceId } : {}),
        ...(selectedDevice?.label ? { deviceLabel: selectedDevice.label } : {}),
      });
      onClose();
    } finally {
      cleanupRecording();
    }
  }, [cleanupRecording, isRecording, onAudioCaptured, onClose, selectedDevice, selectedDeviceId]);

  const durationLabel = useMemo(() => {
    const totalSeconds = Math.floor(durationMs / 1000);
    const m = Math.floor(totalSeconds / 60);
    const s = totalSeconds % 60;
    return `${m}:${s.toString().padStart(2, '0')}`;
  }, [durationMs]);

  return (
    <Dialog isOpen={isOpen} onClose={onClose} title={t('chat.captureAudioClip')} maxWidth="lg">
      <div className="space-y-4">
        <p className="text-sm text-neutral-600">{t('chat.selectMicrophoneAndRecord')}</p>

        <div className="space-y-2">
          <label
            htmlFor="microphone-device-select"
            className="text-xs font-medium text-neutral-700"
          >
            {t('chat.microphoneDevice')}
          </label>
          <select
            id="microphone-device-select"
            value={selectedDeviceId}
            onChange={handleDeviceChange}
            disabled={isRequesting || isRecording || microphones.length <= 1}
            className="w-full rounded-lg border border-neutral-300 bg-neutral-50 px-3 py-2 text-sm text-neutral-900 focus:outline-none focus:ring-2 focus:ring-sky-500/40 disabled:opacity-60"
          >
            {microphones.length === 0 ? (
              <option value="">{t('chat.noMicrophoneDevicesFound')}</option>
            ) : (
              microphones.map((mic, index) => (
                <option key={mic.deviceId || `mic-${index}`} value={mic.deviceId}>
                  {mic.label || `Microphone ${index + 1}`}
                </option>
              ))
            )}
          </select>
        </div>

        {error ? (
          <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
            {error}
          </div>
        ) : null}

        <div className="rounded-xl border border-neutral-200 bg-neutral-50 px-4 py-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 text-sm text-neutral-700">
              <Mic size={16} className="text-sky-700" />
              <span>{isRecording ? t('common.status.recording') : t('common.status.idle')}</span>
            </div>
            <div className="text-sm tabular-nums text-neutral-700">{durationLabel}</div>
          </div>
        </div>

        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={handleStart}
            disabled={isRequesting || isRecording}
            className="inline-flex items-center gap-2 rounded-lg border border-neutral-300 bg-neutral-900 px-4 py-2 text-sm font-medium text-white transition-all hover:bg-neutral-800 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {isRequesting ? <Loader2 size={14} className="animate-spin" /> : <Mic size={14} />}
            {t('common.action.start')}
          </button>
          <button
            type="button"
            onClick={handleStopAndAttach}
            disabled={!isRecording}
            className="inline-flex items-center gap-2 rounded-lg bg-gradient-to-r from-blue-600 to-sky-500 px-4 py-2 text-sm font-medium text-white transition-all hover:shadow-[0_0_20px_rgba(59,130,246,0.4)] disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Square size={14} />
            {t('common.action.stopAndAttach')}
          </button>
        </div>
      </div>
    </Dialog>
  );
});

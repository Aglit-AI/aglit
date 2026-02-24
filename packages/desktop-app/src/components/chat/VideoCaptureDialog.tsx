import { useTypedTranslation } from '@/i18n';

import { type ChangeEvent, memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { Loader2, Square, Video } from 'lucide-react';

import { Dialog } from '../Dialog';

export interface CapturedVideoClip {
  file: File;
  deviceId?: string;
  deviceLabel?: string;
}

interface VideoCaptureDialogProps {
  isOpen: boolean;
  onClose: () => void;
  onVideoCaptured: (clip: CapturedVideoClip) => void;
}

const resolveVideoErrorKey = (
  error: unknown
):
  | 'chat.cameraPermissionDenied'
  | 'chat.cameraNotAvailable'
  | 'chat.failedToStartCamera' => {
  if (
    error instanceof DOMException &&
    (error.name === 'NotAllowedError' || error.name === 'PermissionDeniedError')
  ) {
    return 'chat.cameraPermissionDenied';
  }
  if (error instanceof DOMException && error.name === 'NotFoundError') {
    return 'chat.cameraNotAvailable';
  }
  return 'chat.failedToStartCamera';
};

const pickVideoMimeType = (): { mimeType: string; extension: string } => {
  const supports = (mimeType: string) => {
    try {
      return typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(mimeType);
    } catch {
      return false;
    }
  };

  const candidates: Array<{ mimeType: string; extension: string }> = [
    { mimeType: 'video/webm;codecs=vp9,opus', extension: 'webm' },
    { mimeType: 'video/webm;codecs=vp8,opus', extension: 'webm' },
    { mimeType: 'video/webm', extension: 'webm' },
    { mimeType: 'video/mp4', extension: 'mp4' },
  ];

  for (const candidate of candidates) {
    if (supports(candidate.mimeType)) {
      return candidate;
    }
  }

  return { mimeType: '', extension: 'webm' };
};

export const VideoCaptureDialog = memo(function VideoCaptureDialog({
  isOpen,
  onClose,
  onVideoCaptured,
}: VideoCaptureDialogProps) {
  const { t } = useTypedTranslation();
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const startedAtRef = useRef<number | null>(null);

  const [cameras, setCameras] = useState<MediaDeviceInfo[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState<string>('');
  const [isStarting, setIsStarting] = useState(false);
  const [isRecording, setIsRecording] = useState(false);
  const [durationMs, setDurationMs] = useState(0);
  const [error, setError] = useState<string | null>(null);

  const stopMedia = useCallback(() => {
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

    const stream = streamRef.current;
    if (stream) {
      stream.getTracks().forEach(track => track.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
  }, []);

  const refreshCameraDevices = useCallback(async (): Promise<MediaDeviceInfo[]> => {
    if (!navigator.mediaDevices?.enumerateDevices) {
      return [];
    }
    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices.filter(device => device.kind === 'videoinput');
  }, []);

  const startPreview = useCallback(
    async (deviceId?: string) => {
      if (!navigator.mediaDevices?.getUserMedia) {
        setError(t('chat.cameraNotAvailable'));
        return;
      }

      setIsStarting(true);
      setError(null);
      stopMedia();

      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: deviceId ? { deviceId: { exact: deviceId } } : { facingMode: 'user' },
          audio: true,
        });

        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play();
        }

        const availableCameras = await refreshCameraDevices();
        setCameras(availableCameras);

        const activeDeviceId = stream.getVideoTracks()[0]?.getSettings().deviceId;
        if (activeDeviceId) {
          setSelectedDeviceId(activeDeviceId);
        } else if (deviceId) {
          setSelectedDeviceId(deviceId);
        } else if (availableCameras[0]?.deviceId) {
          setSelectedDeviceId(availableCameras[0].deviceId);
        }
      } catch (err) {
        console.error('Failed to start video preview:', err);
        setError(t(resolveVideoErrorKey(err)));
      } finally {
        setIsStarting(false);
      }
    },
    [refreshCameraDevices, stopMedia, t]
  );

  useEffect(() => {
    if (!isOpen) {
      stopMedia();
      setError(null);
      return;
    }

    void startPreview(selectedDeviceId || undefined);
    return () => {
      stopMedia();
    };
  }, [isOpen, startPreview, stopMedia]);

  useEffect(() => {
    if (!isRecording) {
      return;
    }
    const id = window.setInterval(() => {
      const startedAt = startedAtRef.current;
      if (!startedAt) {
        return;
      }
      setDurationMs(Date.now() - startedAt);
    }, 200);
    return () => window.clearInterval(id);
  }, [isRecording]);

  const selectedDevice = useMemo(
    () => cameras.find(device => device.deviceId === selectedDeviceId),
    [cameras, selectedDeviceId]
  );

  const handleDeviceChange = (event: ChangeEvent<HTMLSelectElement>) => {
    const nextDeviceId = event.target.value;
    setSelectedDeviceId(nextDeviceId);
    void startPreview(nextDeviceId || undefined);
  };

  const handleStartRecording = useCallback(() => {
    if (isRecording || isStarting) {
      return;
    }

    const stream = streamRef.current;
    if (!stream) {
      setError(t('chat.failedToStartCamera'));
      return;
    }
    if (typeof MediaRecorder === 'undefined') {
      setError(t('chat.failedToStartCamera'));
      return;
    }

    setError(null);
    chunksRef.current = [];

    try {
      const { mimeType } = pickVideoMimeType();
      const recorder =
        mimeType && mimeType.trim().length > 0
          ? new MediaRecorder(stream, { mimeType })
          : new MediaRecorder(stream);

      recorder.ondataavailable = event => {
        if (event.data && event.data.size > 0) {
          chunksRef.current.push(event.data);
        }
      };

      mediaRecorderRef.current = recorder;
      startedAtRef.current = Date.now();
      setDurationMs(0);
      setIsRecording(true);
      recorder.start();
    } catch (err) {
      console.error('Failed to start video recording:', err);
      setError(t('chat.failedToStartCamera'));
      setIsRecording(false);
    }
  }, [isRecording, isStarting, t]);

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

      const { extension } = pickVideoMimeType();
      const blobType = recorder.mimeType || 'video/webm';
      const timestamp = Date.now();
      const filename = `video-capture-${timestamp}.${extension}`;
      const blob = new Blob(chunksRef.current, { type: blobType });
      const file = new File([blob], filename, { type: blobType });

      onVideoCaptured({
        file,
        ...(selectedDeviceId ? { deviceId: selectedDeviceId } : {}),
        ...(selectedDevice?.label ? { deviceLabel: selectedDevice.label } : {}),
      });
      onClose();
    } finally {
      stopMedia();
    }
  }, [isRecording, onClose, onVideoCaptured, selectedDevice, selectedDeviceId, stopMedia]);

  const durationLabel = useMemo(() => {
    const totalSeconds = Math.floor(durationMs / 1000);
    const m = Math.floor(totalSeconds / 60);
    const s = totalSeconds % 60;
    return `${m}:${s.toString().padStart(2, '0')}`;
  }, [durationMs]);

  return (
    <Dialog isOpen={isOpen} onClose={onClose} title={t('chat.captureVideoClip')} maxWidth="lg">
      <div className="space-y-4">
        <p className="text-sm text-slate-300/80">{t('chat.selectCameraAndRecordVideo')}</p>

        <div className="space-y-2">
          <label htmlFor="video-device-select" className="text-xs font-medium text-slate-300">
            {t('chat.cameraDevice')}
          </label>
          <select
            id="video-device-select"
            value={selectedDeviceId}
            onChange={handleDeviceChange}
            disabled={isStarting || isRecording || cameras.length <= 1}
            className="w-full rounded-lg border border-slate-600/60 bg-slate-800/60 px-3 py-2 text-sm text-slate-100 focus:outline-none focus:ring-2 focus:ring-sky-500/40 disabled:opacity-60"
          >
            {cameras.length === 0 ? (
              <option value="">{t('chat.noCameraDevicesFound')}</option>
            ) : (
              cameras.map((camera, index) => (
                <option key={camera.deviceId || `camera-${index}`} value={camera.deviceId}>
                  {camera.label || `Camera ${index + 1}`}
                </option>
              ))
            )}
          </select>
        </div>

        {error ? (
          <div className="rounded-lg border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-200">
            {error}
          </div>
        ) : null}

        <div className="relative overflow-hidden rounded-xl border border-slate-700/60 bg-black/50">
          <video
            ref={videoRef}
            autoPlay
            playsInline
            muted
            className="h-[320px] w-full object-cover bg-slate-900"
          />
          {isStarting && (
            <div className="absolute inset-0 flex items-center justify-center bg-black/45">
              <Loader2 className="h-7 w-7 animate-spin text-sky-300" />
            </div>
          )}
          {isRecording ? (
            <div className="absolute left-3 top-3 flex items-center gap-2 rounded-full bg-black/65 px-3 py-1 text-xs text-red-200">
              <span className="h-2 w-2 rounded-full bg-red-400 animate-pulse" />
              REC {durationLabel}
            </div>
          ) : null}
        </div>

        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={handleStartRecording}
            disabled={isStarting || isRecording || Boolean(error)}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-600/60 bg-slate-800/60 px-4 py-2 text-sm font-medium text-slate-100 transition-all hover:bg-slate-700/80 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {isStarting ? <Loader2 size={14} className="animate-spin" /> : <Video size={14} />}
            {t('common.action.start')}
          </button>
          <button
            type="button"
            onClick={handleStopAndAttach}
            disabled={!isRecording}
            className="inline-flex items-center gap-2 rounded-lg bg-gradient-to-r from-blue-600 to-sky-500 px-4 py-2 text-sm font-medium text-white transition-all hover:shadow-[0_0_20px_rgba(59,130,246,0.4)] disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Square size={14} />
            {t('common.action.stop')}
          </button>
        </div>
      </div>
    </Dialog>
  );
});

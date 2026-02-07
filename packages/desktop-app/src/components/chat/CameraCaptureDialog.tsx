import { useTypedTranslation } from '@/i18n';

import { type ChangeEvent, memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { Camera, Loader2 } from 'lucide-react';

import { Dialog } from '../Dialog';

export interface CapturedCameraPhoto {
  data: string;
  mimeType: string;
  width: number;
  height: number;
  deviceId?: string;
  deviceLabel?: string;
}

interface CameraCaptureDialogProps {
  isOpen: boolean;
  onClose: () => void;
  onPhotoCaptured: (photo: CapturedCameraPhoto) => void;
}

const resolveCameraErrorKey = (
  error: unknown
): 'chat.cameraPermissionDenied' | 'chat.failedToStartCamera' => {
  if (
    error instanceof DOMException &&
    (error.name === 'NotAllowedError' || error.name === 'PermissionDeniedError')
  ) {
    return 'chat.cameraPermissionDenied';
  }
  return 'chat.failedToStartCamera';
};

export const CameraCaptureDialog = memo(function CameraCaptureDialog({
  isOpen,
  onClose,
  onPhotoCaptured,
}: CameraCaptureDialogProps) {
  const { t } = useTypedTranslation();
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);

  const [cameras, setCameras] = useState<MediaDeviceInfo[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState<string>('');
  const [isStarting, setIsStarting] = useState(false);
  const [isCapturing, setIsCapturing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const stopCamera = useCallback(() => {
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

  const startCamera = useCallback(
    async (deviceId?: string) => {
      if (!navigator.mediaDevices?.getUserMedia) {
        setError(t('chat.cameraNotAvailable'));
        return;
      }

      setIsStarting(true);
      setError(null);
      stopCamera();

      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: deviceId ? { deviceId: { exact: deviceId } } : { facingMode: 'user' },
          audio: false,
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
        console.error('Failed to start camera preview:', err);
        setError(t(resolveCameraErrorKey(err)));
      } finally {
        setIsStarting(false);
      }
    },
    [refreshCameraDevices, stopCamera, t]
  );

  useEffect(() => {
    if (!isOpen) {
      stopCamera();
      setError(null);
      return;
    }

    void startCamera(selectedDeviceId || undefined);
    return () => {
      stopCamera();
    };
  }, [isOpen, startCamera, stopCamera]);

  const selectedDevice = useMemo(
    () => cameras.find(device => device.deviceId === selectedDeviceId),
    [cameras, selectedDeviceId]
  );

  const handleDeviceChange = (event: ChangeEvent<HTMLSelectElement>) => {
    const nextDeviceId = event.target.value;
    setSelectedDeviceId(nextDeviceId);
    void startCamera(nextDeviceId || undefined);
  };

  const handleCapture = () => {
    const video = videoRef.current;
    if (!video) {
      setError(t('chat.failedToCapture'));
      return;
    }

    const width = video.videoWidth;
    const height = video.videoHeight;
    if (!width || !height) {
      setError(t('chat.failedToCapture'));
      return;
    }

    setIsCapturing(true);
    try {
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;

      const ctx = canvas.getContext('2d');
      if (!ctx) {
        setError(t('chat.failedToCapture'));
        setIsCapturing(false);
        return;
      }

      ctx.drawImage(video, 0, 0, width, height);
      const dataUrl = canvas.toDataURL('image/png');
      const commaIndex = dataUrl.indexOf(',');
      const base64 = commaIndex >= 0 ? dataUrl.slice(commaIndex + 1) : dataUrl;

      onPhotoCaptured({
        data: base64,
        mimeType: 'image/png',
        width,
        height,
        ...(selectedDeviceId ? { deviceId: selectedDeviceId } : {}),
        ...(selectedDevice?.label ? { deviceLabel: selectedDevice.label } : {}),
      });
      onClose();
    } catch (err) {
      console.error('Failed to capture camera frame:', err);
      setError(t('chat.failedToCapture'));
    } finally {
      setIsCapturing(false);
    }
  };

  return (
    <Dialog isOpen={isOpen} onClose={onClose} title={t('chat.captureCameraPhoto')} maxWidth="lg">
      <div className="space-y-4">
        <p className="text-sm text-slate-300/80">{t('chat.selectCameraAndCapture')}</p>

        <div className="space-y-2">
          <label htmlFor="camera-device-select" className="text-xs font-medium text-slate-300">
            {t('chat.cameraDevice')}
          </label>
          <select
            id="camera-device-select"
            value={selectedDeviceId}
            onChange={handleDeviceChange}
            disabled={isStarting || isCapturing || cameras.length <= 1}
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
          {(isStarting || isCapturing) && (
            <div className="absolute inset-0 flex items-center justify-center bg-black/45">
              <Loader2 className="h-7 w-7 animate-spin text-sky-300" />
            </div>
          )}
        </div>

        <div className="flex justify-end">
          <button
            type="button"
            onClick={handleCapture}
            disabled={isStarting || isCapturing || Boolean(error)}
            className="inline-flex items-center gap-2 rounded-lg bg-gradient-to-r from-blue-600 to-sky-500 px-4 py-2 text-sm font-medium text-white transition-all hover:shadow-[0_0_20px_rgba(59,130,246,0.4)] disabled:cursor-not-allowed disabled:opacity-50"
          >
            {isCapturing ? <Loader2 size={14} className="animate-spin" /> : <Camera size={14} />}
            {t('common.action.capture')}
          </button>
        </div>
      </div>
    </Dialog>
  );
});

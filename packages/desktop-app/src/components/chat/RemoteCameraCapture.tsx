/**
 * Remote Camera Capture Component
 *
 * Handles capturing camera frames from the client device when requested
 * by the agent via the p1_camera tool with source: 'remote'.
 *
 * Flow:
 * 1. Agent calls p1_camera with action: 'create', source: 'remote'
 * 2. Server emits 'remote_camera_request' event to client
 * 3. This component receives the event, prompts user for camera permission
 * 4. On permission granted, starts capturing frames at specified FPS
 * 5. Frames are sent to server via POST /chats/{sessionId}/remote-camera/frames
 * 6. Agent receives frames via live stream events
 */
import { useCallback, useEffect, useRef, useState } from 'react';

import { ChatApiEndpoint } from '@aglit-ai/types';

import { getChatAPI } from '../../api/chat-api';

interface RemoteCameraRequest {
  streamId: string;
  fps?: number;
  width?: number;
  height?: number;
  label?: string;
  facingMode?: 'user' | 'environment';
}

interface RemoteCameraState {
  streamId: string | null;
  status: 'idle' | 'requesting' | 'capturing' | 'stopped' | 'error';
  error?: string;
  fps: number;
  width?: number;
  height?: number;
  frameCount: number;
}

interface RemoteCameraCaptureProps {
  sessionId: string | null;
  onCameraRequest?: (request: RemoteCameraRequest) => void;
  onCameraStarted?: (streamId: string) => void;
  onCameraStopped?: (streamId: string, reason: string) => void;
  onError?: (error: string) => void;
}

export function useRemoteCameraCapture({
  sessionId,
  onCameraRequest,
  onCameraStarted,
  onCameraStopped,
  onError,
}: RemoteCameraCaptureProps) {
  const [state, setState] = useState<RemoteCameraState>({
    streamId: null,
    status: 'idle',
    fps: 5,
    frameCount: 0,
  });

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const captureIntervalRef = useRef<number | null>(null);
  const pendingRequestRef = useRef<RemoteCameraRequest | null>(null);

  const chatAPI = getChatAPI();

  const requestNativeCameraPermission = useCallback(async (): Promise<boolean> => {
    const bridge = (window as any)?.ReactNativeWebView;
    if (!bridge?.postMessage) {
      return true;
    }

    return await new Promise(resolve => {
      let settled = false;
      const timeoutId = window.setTimeout(() => {
        if (!settled) {
          settled = true;
          window.removeEventListener('aglit-native-camera-permission' as any, handler as any);
          resolve(true);
        }
      }, 4000);

      const handler = (event: CustomEvent<{ granted?: boolean }>) => {
        if (typeof event.detail?.granted !== 'boolean') {
          return;
        }
        if (!settled) {
          settled = true;
          window.clearTimeout(timeoutId);
          window.removeEventListener('aglit-native-camera-permission' as any, handler as any);
          resolve(event.detail.granted);
        }
      };

      window.addEventListener('aglit-native-camera-permission' as any, handler as any);
      bridge.postMessage(JSON.stringify({ type: 'requestCameraPermission' }));
    });
  }, []);

  // Handle incoming remote camera request
  const handleCameraRequest = useCallback(
    (request: RemoteCameraRequest) => {
      console.log('[RemoteCamera] Received camera request:', request);
      pendingRequestRef.current = request;

      setState(prev => ({
        ...prev,
        streamId: request.streamId,
        status: 'requesting',
        fps: request.fps ?? 5,
        width: request.width,
        height: request.height,
        error: undefined,
      }));

      onCameraRequest?.(request);
    },
    [onCameraRequest]
  );

  // Start capturing from camera
  const startCapture = useCallback(async () => {
    const request = pendingRequestRef.current;
    if (!request || !sessionId) {
      return;
    }

    try {
      const nativeGranted = await requestNativeCameraPermission();
      if (!nativeGranted) {
        throw new Error('Camera permission denied');
      }

      // Request camera permission
      const constraints: MediaStreamConstraints = {
        video: {
          facingMode: request.facingMode ?? 'user',
          width: request.width ? { ideal: request.width } : undefined,
          height: request.height ? { ideal: request.height } : undefined,
        },
        audio: false,
      };

      const stream = await navigator.mediaDevices.getUserMedia(constraints);
      streamRef.current = stream;

      // Create video element for preview
      const video = document.createElement('video');
      video.srcObject = stream;
      video.autoplay = true;
      video.playsInline = true;
      videoRef.current = video;

      // Wait for video to be ready
      await new Promise<void>(resolve => {
        video.onloadedmetadata = () => {
          video.play();
          resolve();
        };
      });

      // Create canvas for frame capture
      const canvas = document.createElement('canvas');
      const actualWidth = video.videoWidth;
      const actualHeight = video.videoHeight;
      canvas.width = actualWidth;
      canvas.height = actualHeight;
      canvasRef.current = canvas;

      // Notify server that camera started
      const deviceLabel = stream.getVideoTracks()[0]?.label ?? 'Camera';
      const startEndpoint =
        chatAPI.getContext() === 'public-remote'
          ? ChatApiEndpoint.START_REMOTE_CAMERA_PUBLIC
          : ChatApiEndpoint.START_REMOTE_CAMERA;
      await chatAPI.requestEndpoint(startEndpoint, {
        method: 'POST',
        params: { sessionId },
        body: {
          streamId: request.streamId,
          deviceLabel,
          fps: request.fps ?? 5,
          width: actualWidth,
          height: actualHeight,
        },
        sessionId,
      });

      setState(prev => ({
        ...prev,
        status: 'capturing',
        width: actualWidth,
        height: actualHeight,
      }));

      onCameraStarted?.(request.streamId);

      // Start frame capture interval
      const fps = request.fps ?? 5;
      const intervalMs = Math.floor(1000 / fps);

      captureIntervalRef.current = window.setInterval(async () => {
        await captureAndSendFrame(request.streamId);
      }, intervalMs);
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : 'Failed to access camera';
      console.error('[RemoteCamera] Error starting capture:', errorMessage);

      setState(prev => ({
        ...prev,
        status: 'error',
        error: errorMessage,
      }));

      // Notify server about permission denied
      if (sessionId && request.streamId) {
        try {
          const stopEndpoint =
            chatAPI.getContext() === 'public-remote'
              ? ChatApiEndpoint.STOP_REMOTE_CAMERA_PUBLIC
              : ChatApiEndpoint.STOP_REMOTE_CAMERA;
          await chatAPI.requestEndpoint(stopEndpoint, {
            method: 'POST',
            params: { sessionId },
            body: {
              streamId: request.streamId,
              reason: 'permission_denied',
            },
            sessionId,
          });
        } catch {
          // Ignore notification errors
        }
      }

      onError?.(errorMessage);
    }
  }, [sessionId, chatAPI, onCameraStarted, onError, requestNativeCameraPermission]);

  // Capture and send a single frame
  const captureAndSendFrame = useCallback(
    async (streamId: string) => {
      const video = videoRef.current;
      const canvas = canvasRef.current;
      if (!video || !canvas || !sessionId) {
        return;
      }

      try {
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          return;
        }

        // Draw video frame to canvas
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

        // Convert to base64 JPEG data URL
        const dataUrl = canvas.toDataURL('image/jpeg', 0.8);

        if (!dataUrl) {
          return;
        }

        // Send frame to server using JSON with base64-encoded data
        const uploadEndpoint =
          chatAPI.getContext() === 'public-remote'
            ? ChatApiEndpoint.UPLOAD_REMOTE_CAMERA_FRAME_PUBLIC
            : ChatApiEndpoint.UPLOAD_REMOTE_CAMERA_FRAME;
        await chatAPI.requestEndpoint(uploadEndpoint, {
          method: 'POST',
          params: { sessionId },
          body: {
            streamId,
            frame: dataUrl, // Send as data URL, server will extract base64
            timestamp: Date.now(),
            width: canvas.width,
            height: canvas.height,
          },
          sessionId,
        });

        setState(prev => ({
          ...prev,
          frameCount: prev.frameCount + 1,
        }));
      } catch (err) {
        console.warn('[RemoteCamera] Failed to send frame:', err);
        // Don't stop on individual frame failures
      }
    },
    [sessionId, chatAPI]
  );

  // Stop camera capture
  const stopCapture = useCallback(
    async (reason: 'user_stopped' | 'error' = 'user_stopped') => {
      // Clear capture interval
      if (captureIntervalRef.current) {
        clearInterval(captureIntervalRef.current);
        captureIntervalRef.current = null;
      }

      // Stop media stream
      if (streamRef.current) {
        streamRef.current.getTracks().forEach(track => track.stop());
        streamRef.current = null;
      }

      // Clear video and canvas refs
      videoRef.current = null;
      canvasRef.current = null;

      const streamId = state.streamId;

      // Notify server
      if (sessionId && streamId) {
        try {
          const stopEndpoint =
            chatAPI.getContext() === 'public-remote'
              ? ChatApiEndpoint.STOP_REMOTE_CAMERA_PUBLIC
              : ChatApiEndpoint.STOP_REMOTE_CAMERA;
          await chatAPI.requestEndpoint(stopEndpoint, {
            method: 'POST',
            params: { sessionId },
            body: {
              streamId,
              reason,
            },
            sessionId,
          });
        } catch {
          // Ignore notification errors
        }
      }

      setState(prev => ({
        ...prev,
        status: 'stopped',
        streamId: null,
      }));

      pendingRequestRef.current = null;

      if (streamId) {
        onCameraStopped?.(streamId, reason);
      }
    },
    [sessionId, state.streamId, chatAPI, onCameraStopped]
  );

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      if (captureIntervalRef.current) {
        clearInterval(captureIntervalRef.current);
      }
      if (streamRef.current) {
        streamRef.current.getTracks().forEach(track => track.stop());
      }
    };
  }, []);

  return {
    state,
    handleCameraRequest,
    startCapture,
    stopCapture,
    isCapturing: state.status === 'capturing',
    isPending: state.status === 'requesting',
  };
}

/**
 * Provider component that listens for remote camera request events
 * and manages the camera capture lifecycle.
 */
export function RemoteCameraProvider({
  sessionId,
  children,
}: {
  sessionId: string | null;
  children?: React.ReactNode;
}) {
  const { handleCameraRequest, startCapture, state, isPending } = useRemoteCameraCapture({
    sessionId,
  });

  // Listen for remote_camera_request events via session-specific custom event
  useEffect(() => {
    if (!sessionId) {
      return;
    }

    const handleEvent = (e: CustomEvent<{ type: string; data?: unknown }>) => {
      if (e.detail?.type === 'remote_camera_request') {
        const data = e.detail.data as RemoteCameraRequest | undefined;
        if (data?.streamId) {
          handleCameraRequest(data);
        }
      }
    };

    // Listen for session-specific events (matching avatar controller pattern)
    const eventName = `aglit-session-event-${sessionId}`;
    window.addEventListener(eventName as any, handleEvent as any);

    // Also listen for global remote camera events
    window.addEventListener('aglit-remote-camera-request' as any, handleEvent as any);

    return () => {
      window.removeEventListener(eventName as any, handleEvent as any);
      window.removeEventListener('aglit-remote-camera-request' as any, handleEvent as any);
    };
  }, [sessionId, handleCameraRequest]);

  // Auto-start capture when permission is requested (can be customized)
  useEffect(() => {
    if (isPending) {
      startCapture();
    }
  }, [isPending, startCapture]);

  return (
    <>
      {children}
      {/* Camera permission dialog could be rendered here */}
      {state.status === 'error' && (
        <div className="remote-camera-error">Camera access error: {state.error}</div>
      )}
    </>
  );
}

export default RemoteCameraProvider;

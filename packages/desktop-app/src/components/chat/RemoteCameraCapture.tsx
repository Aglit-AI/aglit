/**
 * Remote Camera Capture Component
 *
 * Handles capturing camera frames from the client device when requested
 * by the agent via the p1_camera tool with source: 'remote'.
 *
 * Flow:
 * 1. Agent calls p1_camera with action: 'capture', source: 'remote'
 * 2. Server emits 'remote_camera_request' event to client
 * 3. This component receives the event and reports a pending permission request
 * 4. On permission granted, starts capturing frames at specified FPS
 * 5. Frames are sent to server via POST /chats/{sessionId}/remote-camera/frames
 * 6. Agent receives frames via live stream events
 */
import { useCallback, useEffect, useRef, useState } from 'react';

import { RuntimeApiEndpoint } from '@aglit-ai/types';

import { getRuntimeAPI } from '../../api/runtime-api';
import { useLiveStreamStore } from '../../stores/liveStreamStore';
import { ENABLE_SESSION_DEBUG_LOGS } from '../../utils/debugFlags';

const remoteCameraDebugLog: (...args: Parameters<typeof console.log>) => void =
  ENABLE_SESSION_DEBUG_LOGS ? (...args) => console.log(...args) : () => {};

export interface RemoteCameraRequest {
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

export type RemoteCameraStopReason =
  | 'user_stopped'
  | 'permission_denied'
  | 'device_disconnected'
  | 'error';

export interface RemoteCameraApprovalControls {
  approvePendingRequest: () => Promise<void>;
  rejectPendingRequest: (reason?: RemoteCameraStopReason) => Promise<void>;
}

interface RemoteCameraCaptureProps {
  sessionId: string | null;
  agentId?: string | null;
  onCameraRequest?: (request: RemoteCameraRequest) => void;
  onCameraStarted?: (streamId: string) => void;
  onCameraStopped?: (streamId: string, reason: RemoteCameraStopReason) => void;
  onError?: (error: string) => void;
}

export function useRemoteCameraCapture({
  sessionId,
  agentId,
  onCameraRequest,
  onCameraStarted,
  onCameraStopped,
  onError,
}: RemoteCameraCaptureProps) {
  const [state, setState] = useState<RemoteCameraState>({
    streamId: null,
    status: 'idle',
    fps: 0.5,
    frameCount: 0,
  });

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const captureIntervalRef = useRef<number | null>(null);
  const pendingRequestRef = useRef<RemoteCameraRequest | null>(null);
  const deviceLabelRef = useRef<string | null>(null);
  const stateRef = useRef(state);

  const runtimeAPI = getRuntimeAPI();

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

  useEffect(() => {
    stateRef.current = state;
  }, [state]);

  // Handle incoming remote camera request
  const handleCameraRequest = useCallback(
    (request: RemoteCameraRequest) => {
      const currentState = stateRef.current;
      remoteCameraDebugLog('[RemoteCamera] 📷 Received camera request:', request);
      remoteCameraDebugLog('[RemoteCamera] 📷 Current state:', currentState);
      pendingRequestRef.current = request;

      setState(prev => {
        if (prev.status === 'requesting' && prev.streamId === request.streamId) {
          return prev;
        }
        return {
          ...prev,
          streamId: request.streamId,
          status: 'requesting',
          fps: request.fps ?? 0.5,
          width: request.width,
          height: request.height,
          error: undefined,
        };
      });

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

      // Create canvas for frame capture (limit resolution for performance)
      const canvas = document.createElement('canvas');
      const videoWidth = video.videoWidth;
      const videoHeight = video.videoHeight;
      const maxDimension = 640; // Limit to 640px for faster uploads
      let actualWidth = videoWidth;
      let actualHeight = videoHeight;
      if (videoWidth > maxDimension || videoHeight > maxDimension) {
        const scale = maxDimension / Math.max(videoWidth, videoHeight);
        actualWidth = Math.round(videoWidth * scale);
        actualHeight = Math.round(videoHeight * scale);
      }
      canvas.width = actualWidth;
      canvas.height = actualHeight;
      canvasRef.current = canvas;

      // Notify server that camera started
      const deviceLabel = stream.getVideoTracks()[0]?.label ?? 'Camera';
      deviceLabelRef.current = deviceLabel;
      const startEndpoint =
        runtimeAPI.getContext() === 'public-remote'
          ? RuntimeApiEndpoint.START_REMOTE_CAMERA_PUBLIC
          : RuntimeApiEndpoint.START_REMOTE_CAMERA;
      await runtimeAPI.requestEndpoint(startEndpoint, {
        method: 'POST',
        params: { sessionId },
        body: {
          streamId: request.streamId,
          deviceLabel,
          fps: request.fps ?? 0.5,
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

      // Start frame capture loop using setTimeout (not setInterval)
      // This ensures we wait for each frame to finish before starting the next
      const fps = request.fps ?? 0.5;
      const intervalMs = Math.floor(1000 / fps);

      const captureLoop = async () => {
        if (!streamRef.current) return; // Stop if camera was stopped

        const startTime = Date.now();
        await captureAndSendFrame(request.streamId);
        const elapsed = Date.now() - startTime;

        // Schedule next capture, accounting for time already spent
        const nextDelay = Math.max(0, intervalMs - elapsed);
        captureIntervalRef.current = window.setTimeout(captureLoop, nextDelay);
      };

      // Start the capture loop
      captureLoop();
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
            runtimeAPI.getContext() === 'public-remote'
              ? RuntimeApiEndpoint.STOP_REMOTE_CAMERA_PUBLIC
              : RuntimeApiEndpoint.STOP_REMOTE_CAMERA;
          await runtimeAPI.requestEndpoint(stopEndpoint, {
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
  }, [sessionId, runtimeAPI, onCameraStarted, onError, requestNativeCameraPermission]);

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

        const frameTimestamp = Date.now();

        // Send frame to server using JSON with base64-encoded data
        const uploadEndpoint =
          runtimeAPI.getContext() === 'public-remote'
            ? RuntimeApiEndpoint.UPLOAD_REMOTE_CAMERA_FRAME_PUBLIC
            : RuntimeApiEndpoint.UPLOAD_REMOTE_CAMERA_FRAME;
        const uploadResponse = await runtimeAPI.requestEndpoint<{
          success?: boolean;
          frameId?: string;
        }>(uploadEndpoint, {
          method: 'POST',
          params: { sessionId },
          body: {
            streamId,
            frame: dataUrl, // Send as data URL, server will extract base64
            timestamp: frameTimestamp,
            width: canvas.width,
            height: canvas.height,
          },
          sessionId,
        });

        const frameId =
          uploadResponse && uploadResponse.success !== false ? uploadResponse.frameId : undefined;
        if (frameId && agentId) {
          const encodedAgent = encodeURIComponent(agentId);
          const encodedSession = encodeURIComponent(sessionId);
          const encodedStream = encodeURIComponent(streamId);
          const encodedFrame = encodeURIComponent(frameId);
          const framePath = `/session-assets/${encodedAgent}/${encodedSession}/remote-camera/${encodedStream}/frames/${encodedFrame}.jpg`;
          const deviceLabel = deviceLabelRef.current ?? 'Camera';
          useLiveStreamStore.getState().ingestEvent(
            sessionId,
            {
              streamId,
              sessionId,
              agentId,
              appId: 'remote-camera',
              appName: 'Camera',
              windowId: streamId,
              windowName: deviceLabel,
              timestamp: frameTimestamp,
              updatedAt: frameTimestamp,
              status: 'running',
              frames: [
                {
                  type: 'visual',
                  path: framePath,
                  timestamp: frameTimestamp,
                  captureWidth: canvas.width,
                  captureHeight: canvas.height,
                  viewportWidth: canvas.width,
                  viewportHeight: canvas.height,
                },
              ],
            },
            agentId
          );
        }

        setState(prev => ({
          ...prev,
          frameCount: prev.frameCount + 1,
        }));
      } catch (err) {
        console.warn('[RemoteCamera] Failed to send frame:', err);
        // Don't stop on individual frame failures
      }
    },
    [sessionId, agentId, runtimeAPI]
  );

  // Stop camera capture
  const stopCapture = useCallback(
    async (reason: RemoteCameraStopReason = 'user_stopped') => {
      // Clear capture interval
      if (captureIntervalRef.current) {
        clearTimeout(captureIntervalRef.current);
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

      const streamId = state.streamId ?? pendingRequestRef.current?.streamId ?? null;

      // Notify server
      if (sessionId && streamId) {
        try {
          const stopEndpoint =
            runtimeAPI.getContext() === 'public-remote'
              ? RuntimeApiEndpoint.STOP_REMOTE_CAMERA_PUBLIC
              : RuntimeApiEndpoint.STOP_REMOTE_CAMERA;
          await runtimeAPI.requestEndpoint(stopEndpoint, {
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
    [sessionId, state.streamId, runtimeAPI, onCameraStopped]
  );

  // Store current state in refs for cleanup
  const sessionIdRef = useRef(sessionId);
  useEffect(() => {
    sessionIdRef.current = sessionId;
  }, [sessionId]);

  // Cleanup on unmount - stop camera and notify server
  useEffect(() => {
    return () => {
      // Clear capture interval
      if (captureIntervalRef.current) {
        clearTimeout(captureIntervalRef.current);
        captureIntervalRef.current = null;
      }

      // Stop media stream
      if (streamRef.current) {
        streamRef.current.getTracks().forEach(track => track.stop());
        streamRef.current = null;
      }

      // Notify server that camera stopped (fire and forget)
      const currentSessionId = sessionIdRef.current;
      const currentStreamId =
        stateRef.current.streamId ?? pendingRequestRef.current?.streamId ?? null;
      if (currentSessionId && currentStreamId) {
        const stopEndpoint =
          runtimeAPI.getContext() === 'public-remote'
            ? RuntimeApiEndpoint.STOP_REMOTE_CAMERA_PUBLIC
            : RuntimeApiEndpoint.STOP_REMOTE_CAMERA;
        runtimeAPI
          .requestEndpoint(stopEndpoint, {
            method: 'POST',
            params: { sessionId: currentSessionId },
            body: {
              streamId: currentStreamId,
              reason: 'user_stopped',
            },
            sessionId: currentSessionId,
          })
          .catch(() => {
            // Ignore errors during cleanup
          });
      }
    };
  }, [runtimeAPI]);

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
  agentId,
  onCameraRequest,
  onCameraStarted,
  onCameraStopped,
  onCameraError,
  onApprovalControls,
  children,
}: {
  sessionId: string | null;
  agentId?: string | null;
  onCameraRequest?: (request: RemoteCameraRequest) => void;
  onCameraStarted?: (streamId: string) => void;
  onCameraStopped?: (streamId: string, reason: RemoteCameraStopReason) => void;
  onCameraError?: (error: string) => void;
  onApprovalControls?: (controls: RemoteCameraApprovalControls | null) => void;
  children?: React.ReactNode;
}) {
  const { handleCameraRequest, startCapture, stopCapture } = useRemoteCameraCapture({
    sessionId,
    agentId,
    onCameraRequest,
    onCameraStarted,
    onCameraStopped,
    onError: onCameraError,
  });

  // Store the latest sessionId in a ref so the global handler can access it
  const sessionIdRef = useRef<string | null>(sessionId);
  useEffect(() => {
    sessionIdRef.current = sessionId;
  }, [sessionId]);

  // Listen for remote_camera_request events via session-specific custom event
  useEffect(() => {
    remoteCameraDebugLog('[RemoteCamera] 📷 Setting up event listeners, sessionId:', sessionId);

    const handleSessionEvent = (e: CustomEvent<{ type: string; data?: unknown }>) => {
      if (e.detail?.type !== 'remote_camera_request') {
        return;
      }
      const data = e.detail.data as RemoteCameraRequest | undefined;
      remoteCameraDebugLog('[RemoteCamera] 📷 Camera request data:', data);
      if (data?.streamId) {
        handleCameraRequest(data);
      }
    };

    // Session-specific listener (only if sessionId is known)
    let sessionEventName: string | null = null;
    if (sessionId) {
      sessionEventName = `aglit-session-event-${sessionId}`;
      window.addEventListener(sessionEventName as any, handleSessionEvent as any);
      remoteCameraDebugLog('[RemoteCamera] 📷 Listening on:', sessionEventName);
    }

    return () => {
      if (sessionEventName) {
        remoteCameraDebugLog('[RemoteCamera] 📷 Removing session listener:', sessionEventName);
        window.removeEventListener(sessionEventName as any, handleSessionEvent as any);
      }
    };
  }, [sessionId, handleCameraRequest]);

  // Always listen for global events (catches events even before sessionId state updates)
  useEffect(() => {
    const handleGlobalEvent = (
      e: CustomEvent<{ type: string; data?: unknown; sessionId?: string }>
    ) => {
      if (e.detail?.type !== 'remote_camera_request') {
        return;
      }
      const targetSessionId =
        typeof e.detail.sessionId === 'string' && e.detail.sessionId.trim().length > 0
          ? e.detail.sessionId.trim()
          : null;
      const currentSessionId =
        typeof sessionIdRef.current === 'string' && sessionIdRef.current.trim().length > 0
          ? sessionIdRef.current.trim()
          : null;
      if (targetSessionId && currentSessionId && targetSessionId !== currentSessionId) {
        return;
      }
      const data = e.detail.data as RemoteCameraRequest | undefined;
      remoteCameraDebugLog('[RemoteCamera] 📷 Global camera request data:', data);
      if (data?.streamId) {
        handleCameraRequest(data);
      }
    };

    window.addEventListener('aglit-remote-camera-request' as any, handleGlobalEvent as any);
    remoteCameraDebugLog('[RemoteCamera] 📷 Listening on global: aglit-remote-camera-request');

    return () => {
      remoteCameraDebugLog('[RemoteCamera] 📷 Removing global listener');
      window.removeEventListener('aglit-remote-camera-request' as any, handleGlobalEvent as any);
    };
  }, [handleCameraRequest]);

  useEffect(() => {
    if (!onApprovalControls) {
      return;
    }
    onApprovalControls({
      approvePendingRequest: async () => {
        await startCapture();
      },
      rejectPendingRequest: async (reason = 'permission_denied') => {
        await stopCapture(reason);
      },
    });
    return () => {
      onApprovalControls(null);
    };
  }, [onApprovalControls, startCapture, stopCapture]);

  return <>{children}</>;
}

export default RemoteCameraProvider;

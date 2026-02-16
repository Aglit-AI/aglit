/**
 * Remote Camera Capture Component
 *
 * Handles capturing camera frames from the client device when requested
 * by the agent via the p1_camera tool with source: 'remote'.
 *
 * Flow:
 * 1. Agent calls p1_camera with action: 'capture', source: 'remote'
 * 2. Server emits 'remote_camera_request' event to client
 * 3. This component receives the event, prompts user for camera permission
 * 4. On permission granted, starts capturing frames at specified FPS
 * 5. Frames are sent to server via POST /chats/{sessionId}/remote-camera/frames
 * 6. Agent receives frames via live stream events
 */
import { useCallback, useEffect, useRef, useState } from 'react';

import { ChatApiEndpoint } from '@aglit-ai/types';

import { getChatAPI } from '../../api/chat-api';
import { useLiveStreamStore } from '../../stores/liveStreamStore';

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
  agentId?: string | null;
  onCameraRequest?: (request: RemoteCameraRequest) => void;
  onCameraStarted?: (streamId: string) => void;
  onCameraStopped?: (streamId: string, reason: string) => void;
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

  useEffect(() => {
    stateRef.current = state;
  }, [state]);

  // Handle incoming remote camera request
  const handleCameraRequest = useCallback(
    (request: RemoteCameraRequest) => {
      const currentState = stateRef.current;
      console.log('[RemoteCamera] 📷 Received camera request:', request);
      console.log('[RemoteCamera] 📷 Current state:', currentState);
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
        chatAPI.getContext() === 'public-remote'
          ? ChatApiEndpoint.START_REMOTE_CAMERA_PUBLIC
          : ChatApiEndpoint.START_REMOTE_CAMERA;
      await chatAPI.requestEndpoint(startEndpoint, {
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

        const frameTimestamp = Date.now();

        // Send frame to server using JSON with base64-encoded data
        const uploadEndpoint =
          chatAPI.getContext() === 'public-remote'
            ? ChatApiEndpoint.UPLOAD_REMOTE_CAMERA_FRAME_PUBLIC
            : ChatApiEndpoint.UPLOAD_REMOTE_CAMERA_FRAME;
        const uploadResponse = await chatAPI.requestEndpoint<{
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
    [sessionId, agentId, chatAPI]
  );

  // Stop camera capture
  const stopCapture = useCallback(
    async (reason: 'user_stopped' | 'error' = 'user_stopped') => {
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
      const currentStreamId = stateRef.current.streamId;
      if (currentSessionId && currentStreamId) {
        const stopEndpoint =
          chatAPI.getContext() === 'public-remote'
            ? ChatApiEndpoint.STOP_REMOTE_CAMERA_PUBLIC
            : ChatApiEndpoint.STOP_REMOTE_CAMERA;
        chatAPI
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
  }, [chatAPI]);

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
  children,
}: {
  sessionId: string | null;
  agentId?: string | null;
  children?: React.ReactNode;
}) {
  const { handleCameraRequest, startCapture, stopCapture, state, isPending } =
    useRemoteCameraCapture({
      sessionId,
      agentId,
    });

  // Store the latest sessionId in a ref so the global handler can access it
  const sessionIdRef = useRef<string | null>(sessionId);
  useEffect(() => {
    sessionIdRef.current = sessionId;
  }, [sessionId]);

  // Listen for remote_camera_request events via session-specific custom event
  useEffect(() => {
    console.log('[RemoteCamera] 📷 Setting up event listeners, sessionId:', sessionId);

    const handleSessionEvent = (e: CustomEvent<{ type: string; data?: unknown }>) => {
      console.log('[RemoteCamera] 📷 Received session event:', e.detail?.type, e.detail);
      if (e.detail?.type === 'remote_camera_request') {
        const data = e.detail.data as RemoteCameraRequest | undefined;
        console.log('[RemoteCamera] 📷 Camera request data:', data);
        if (data?.streamId) {
          handleCameraRequest(data);
        }
      }
    };

    // Session-specific listener (only if sessionId is known)
    let sessionEventName: string | null = null;
    if (sessionId) {
      sessionEventName = `aglit-session-event-${sessionId}`;
      window.addEventListener(sessionEventName as any, handleSessionEvent as any);
      console.log('[RemoteCamera] 📷 Listening on:', sessionEventName);
    }

    return () => {
      if (sessionEventName) {
        console.log('[RemoteCamera] 📷 Removing session listener:', sessionEventName);
        window.removeEventListener(sessionEventName as any, handleSessionEvent as any);
      }
    };
  }, [sessionId, handleCameraRequest]);

  // Always listen for global events (catches events even before sessionId state updates)
  useEffect(() => {
    const handleGlobalEvent = (
      e: CustomEvent<{ type: string; data?: unknown; sessionId?: string }>
    ) => {
      console.log('[RemoteCamera] 📷 Received global event:', e.detail?.type, e.detail);
      if (e.detail?.type === 'remote_camera_request') {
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
        console.log('[RemoteCamera] 📷 Global camera request data:', data);
        if (data?.streamId) {
          handleCameraRequest(data);
        }
      }
    };

    window.addEventListener('aglit-remote-camera-request' as any, handleGlobalEvent as any);
    console.log('[RemoteCamera] 📷 Listening on global: aglit-remote-camera-request');

    return () => {
      console.log('[RemoteCamera] 📷 Removing global listener');
      window.removeEventListener('aglit-remote-camera-request' as any, handleGlobalEvent as any);
    };
  }, [handleCameraRequest]);

  // Handle user approval/denial
  const handleApprove = () => {
    startCapture();
  };

  const handleDeny = () => {
    stopCapture('user_stopped');
  };

  return (
    <>
      {children}
      {/* Camera permission approval dialog */}
      {isPending && (
        <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/60 backdrop-blur-sm">
          <div className="mx-4 w-full max-w-sm rounded-2xl border border-slate-700/50 bg-slate-900 p-6 shadow-2xl">
            <div className="mb-4 flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-full bg-blue-500/20">
                <svg
                  className="h-5 w-5 text-blue-400"
                  fill="none"
                  viewBox="0 0 24 24"
                  stroke="currentColor"
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth={2}
                    d="M15 10l4.553-2.276A1 1 0 0121 8.618v6.764a1 1 0 01-1.447.894L15 14M5 18h8a2 2 0 002-2V8a2 2 0 00-2-2H5a2 2 0 00-2 2v8a2 2 0 002 2z"
                  />
                </svg>
              </div>
              <div>
                <h3 className="text-lg font-semibold text-white">Camera Access</h3>
                <p className="text-sm text-slate-400">Agent requests camera</p>
              </div>
            </div>
            <p className="mb-6 text-sm text-slate-300">
              The agent wants to access your camera to see what you&apos;re showing. Allow access?
            </p>
            <div className="flex gap-3">
              <button
                onClick={handleDeny}
                className="flex-1 rounded-lg border border-slate-600 bg-slate-800 px-4 py-2.5 text-sm font-medium text-slate-300 transition-colors hover:bg-slate-700"
              >
                Deny
              </button>
              <button
                onClick={handleApprove}
                className="flex-1 rounded-lg bg-blue-600 px-4 py-2.5 text-sm font-medium text-white transition-colors hover:bg-blue-500"
              >
                Allow
              </button>
            </div>
          </div>
        </div>
      )}
      {state.status === 'error' && (
        <div className="fixed bottom-4 right-4 z-[9999] rounded-lg border border-red-500/30 bg-red-900/90 px-4 py-3 text-sm text-red-200 shadow-lg">
          Camera error: {state.error}
        </div>
      )}
    </>
  );
}

export default RemoteCameraProvider;

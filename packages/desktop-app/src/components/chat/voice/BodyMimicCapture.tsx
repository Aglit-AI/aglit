/**
 * BodyMimicCapture.tsx
 *
 * Client-side motion capture component using MediaPipe Holistic + Kalidokit.
 * Captures face expressions (52 blendshapes), body pose, and hand movements
 * from the user's device camera and sends tracking data to the server.
 */
import { useTypedTranslation } from '@/i18n';

import { useCallback, useEffect, useRef, useState } from 'react';

import { RuntimeApiEndpoint } from '@aglit-ai/types';
import { Camera } from '@mediapipe/camera_utils';
import { Holistic, Results as HolisticResults } from '@mediapipe/holistic';
import * as Kalidokit from 'kalidokit';

import { runtimeAPI } from '../../../api/runtime-api';
import type { MimicRequest, MotionFrame } from './useAvatarController';

interface BodyMimicCaptureProps {
  /** Session ID for sending tracking data */
  sessionId: string;
  /** Mimic request configuration */
  request: MimicRequest;
  /** Callback when tracking data is ready */
  onFrame?: (frame: MotionFrame) => void;
  /** API base URL for sending data */
  apiBaseUrl?: string;
  /** Show debug video preview */
  showPreview?: boolean;
}

// Kalidokit pose rig type (not exported, so we define it)
interface KalidokitPoseRig {
  Hips?: { rotation?: { x?: number; y?: number; z?: number } };
  Spine?: { x?: number; y?: number; z?: number };
  LeftUpperArm?: { x?: number; y?: number; z?: number };
  LeftLowerArm?: { x?: number; y?: number; z?: number };
  LeftHand?: { x?: number; y?: number; z?: number };
  RightUpperArm?: { x?: number; y?: number; z?: number };
  RightLowerArm?: { x?: number; y?: number; z?: number };
  RightHand?: { x?: number; y?: number; z?: number };
  // These may not be in Kalidokit's TPose but we handle them anyway
  Chest?: { x?: number; y?: number; z?: number };
  UpperChest?: { x?: number; y?: number; z?: number };
  Neck?: { x?: number; y?: number; z?: number };
  Head?: { x?: number; y?: number; z?: number };
}

export function BodyMimicCapture({
  sessionId,
  request,
  onFrame,
  apiBaseUrl = '',
  showPreview = false,
}: BodyMimicCaptureProps) {
  const { t } = useTypedTranslation();
  const videoRef = useRef<HTMLVideoElement>(null);
  const holisticRef = useRef<Holistic | null>(null);
  const cameraRef = useRef<Camera | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const frameCountRef = useRef(0);
  const lastSendTimeRef = useRef(0);

  // Send tracking frame to server
  const sendTrackingFrame = useCallback(
    async (frame: MotionFrame) => {
      // Throttle to ~30fps
      const now = Date.now();
      if (now - lastSendTimeRef.current < 33) {
        return;
      }
      lastSendTimeRef.current = now;

      // Call local callback
      onFrame?.(frame);

      // Send to server if we have an API URL (used for recording + remote multi-client updates)
      if (apiBaseUrl) {
        try {
          await runtimeAPI.requestEndpoint(RuntimeApiEndpoint.SEND_AVATAR_MIMIC_DATA, {
            input: {
              sessionId,
              streamId: request.streamId,
              ...(request.recordingId ? { recordingId: request.recordingId } : {}),
              frame,
            },
            sessionId,
          });
        } catch (err) {
          console.warn('[BodyMimicCapture] Failed to send frame:', err);
        }
      }

      // Emit local event for VRM avatar to consume
      window.dispatchEvent(
        new CustomEvent(`aglit-session-event-${sessionId}`, {
          detail: {
            type: 'avatar_mimic_data',
            streamId: request.streamId,
            frame,
          },
        })
      );
    },
    [sessionId, request, onFrame, apiBaseUrl]
  );

  // Process MediaPipe results with Kalidokit
  const processResults = useCallback(
    (results: HolisticResults) => {
      frameCountRef.current++;

      const frame: MotionFrame = {
        t: Date.now(),
      };

      // Process face tracking
      if (request.trackFace && results.faceLandmarks) {
        try {
          const faceRig = Kalidokit.Face.solve(results.faceLandmarks, {
            runtime: 'mediapipe',
            video: videoRef.current!,
          });

          if (faceRig) {
            const face: Record<string, number> = {};

            // Extract blendshape values
            // Kalidokit provides eye, brow, mouth, and head tracking
            if (faceRig.eye) {
              face.eyeBlinkLeft = faceRig.eye.l ?? 0;
              face.eyeBlinkRight = faceRig.eye.r ?? 0;
            }

            if (faceRig.brow) {
              face.browDownLeft = 1 - (faceRig.brow ?? 0);
              face.browDownRight = 1 - (faceRig.brow ?? 0);
              face.browInnerUp = faceRig.brow ?? 0;
            }

            if (faceRig.mouth) {
              face.jawOpen = faceRig.mouth.y ?? 0;
              face.mouthSmileLeft = faceRig.mouth.shape?.A ?? 0;
              face.mouthSmileRight = faceRig.mouth.shape?.A ?? 0;
              face.mouthFunnel = faceRig.mouth.shape?.O ?? 0;
              face.mouthPucker = faceRig.mouth.shape?.U ?? 0;
            }

            if (faceRig.pupil) {
              // Map pupil position to look direction
              const lookX = (faceRig.pupil.x ?? 0.5) - 0.5;
              const lookY = (faceRig.pupil.y ?? 0.5) - 0.5;
              face.eyeLookInLeft = lookX > 0 ? lookX * 2 : 0;
              face.eyeLookOutLeft = lookX < 0 ? -lookX * 2 : 0;
              face.eyeLookInRight = lookX < 0 ? -lookX * 2 : 0;
              face.eyeLookOutRight = lookX > 0 ? lookX * 2 : 0;
              face.eyeLookUpLeft = lookY < 0 ? -lookY * 2 : 0;
              face.eyeLookUpRight = lookY < 0 ? -lookY * 2 : 0;
              face.eyeLookDownLeft = lookY > 0 ? lookY * 2 : 0;
              face.eyeLookDownRight = lookY > 0 ? lookY * 2 : 0;
            }

            frame.face = face;
          }
        } catch (err) {
          console.warn('[BodyMimicCapture] Face tracking error:', err);
        }
      }

      // Process body pose tracking
      if (request.trackPose && results.poseLandmarks) {
        try {
          const poseRig = Kalidokit.Pose.solve(results.poseLandmarks, results.poseLandmarks, {
            runtime: 'mediapipe',
            video: videoRef.current!,
          }) as unknown as KalidokitPoseRig;

          if (poseRig) {
            const pose: Record<string, [number, number, number, number]> = {};

            // Convert Kalidokit pose rotations to quaternions
            // Kalidokit outputs Euler angles, we need to convert for VRM
            const toQuaternion = (
              rotation: { x?: number; y?: number; z?: number } | undefined
            ): [number, number, number, number] => {
              if (!rotation) return [0, 0, 0, 1];
              const x = (rotation.x ?? 0) * (Math.PI / 180);
              const y = (rotation.y ?? 0) * (Math.PI / 180);
              const z = (rotation.z ?? 0) * (Math.PI / 180);

              // Euler to quaternion conversion
              const c1 = Math.cos(x / 2);
              const c2 = Math.cos(y / 2);
              const c3 = Math.cos(z / 2);
              const s1 = Math.sin(x / 2);
              const s2 = Math.sin(y / 2);
              const s3 = Math.sin(z / 2);

              return [
                s1 * c2 * c3 + c1 * s2 * s3,
                c1 * s2 * c3 - s1 * c2 * s3,
                c1 * c2 * s3 + s1 * s2 * c3,
                c1 * c2 * c3 - s1 * s2 * s3,
              ];
            };

            if (poseRig.Hips) pose.hips = toQuaternion(poseRig.Hips.rotation);
            if (poseRig.Spine) pose.spine = toQuaternion(poseRig.Spine);
            if (poseRig.Chest) pose.chest = toQuaternion(poseRig.Chest);
            if (poseRig.UpperChest) pose.upperChest = toQuaternion(poseRig.UpperChest);
            if (poseRig.Neck) pose.neck = toQuaternion(poseRig.Neck);
            if (poseRig.Head) pose.head = toQuaternion(poseRig.Head);

            // Arms
            if (poseRig.LeftUpperArm) pose.leftUpperArm = toQuaternion(poseRig.LeftUpperArm);
            if (poseRig.LeftLowerArm) pose.leftLowerArm = toQuaternion(poseRig.LeftLowerArm);
            if (poseRig.LeftHand) pose.leftHand = toQuaternion(poseRig.LeftHand);
            if (poseRig.RightUpperArm) pose.rightUpperArm = toQuaternion(poseRig.RightUpperArm);
            if (poseRig.RightLowerArm) pose.rightLowerArm = toQuaternion(poseRig.RightLowerArm);
            if (poseRig.RightHand) pose.rightHand = toQuaternion(poseRig.RightHand);

            frame.pose = pose;
          }
        } catch (err) {
          console.warn('[BodyMimicCapture] Pose tracking error:', err);
        }
      }

      // Process hand tracking
      if (request.trackHands) {
        try {
          const toQuaternion = (
            rotation: { x?: number; y?: number; z?: number } | undefined
          ): [number, number, number, number] => {
            if (!rotation) return [0, 0, 0, 1];
            const x = (rotation.x ?? 0) * (Math.PI / 180);
            const y = (rotation.y ?? 0) * (Math.PI / 180);
            const z = (rotation.z ?? 0) * (Math.PI / 180);
            const c1 = Math.cos(x / 2);
            const c2 = Math.cos(y / 2);
            const c3 = Math.cos(z / 2);
            const s1 = Math.sin(x / 2);
            const s2 = Math.sin(y / 2);
            const s3 = Math.sin(z / 2);
            return [
              s1 * c2 * c3 + c1 * s2 * s3,
              c1 * s2 * c3 - s1 * c2 * s3,
              c1 * c2 * s3 + s1 * s2 * c3,
              c1 * c2 * c3 - s1 * s2 * s3,
            ];
          };

          if (results.leftHandLandmarks) {
            const leftHandRig = Kalidokit.Hand.solve(results.leftHandLandmarks, 'Left');
            if (leftHandRig) {
              const leftHand: Record<string, [number, number, number, number]> = {};
              // Map Kalidokit hand rig to VRM bones
              Object.entries(leftHandRig).forEach(([finger, rotations]) => {
                if (Array.isArray(rotations)) {
                  rotations.forEach((rot, i) => {
                    const boneName = `${finger.toLowerCase()}${i === 0 ? 'Proximal' : i === 1 ? 'Intermediate' : 'Distal'}`;
                    leftHand[boneName] = toQuaternion(rot);
                  });
                }
              });
              frame.leftHand = leftHand;
            }
          }

          if (results.rightHandLandmarks) {
            const rightHandRig = Kalidokit.Hand.solve(results.rightHandLandmarks, 'Right');
            if (rightHandRig) {
              const rightHand: Record<string, [number, number, number, number]> = {};
              Object.entries(rightHandRig).forEach(([finger, rotations]) => {
                if (Array.isArray(rotations)) {
                  rotations.forEach((rot, i) => {
                    const boneName = `${finger.toLowerCase()}${i === 0 ? 'Proximal' : i === 1 ? 'Intermediate' : 'Distal'}`;
                    rightHand[boneName] = toQuaternion(rot);
                  });
                }
              });
              frame.rightHand = rightHand;
            }
          }
        } catch (err) {
          console.warn('[BodyMimicCapture] Hand tracking error:', err);
        }
      }

      // Send frame if we have any tracking data
      if (frame.face || frame.pose || frame.leftHand || frame.rightHand) {
        sendTrackingFrame(frame);
      }
    },
    [request, sendTrackingFrame]
  );

  // Initialize MediaPipe Holistic
  useEffect(() => {
    let mounted = true;

    const initHolistic = async () => {
      try {
        setIsLoading(true);
        setError(null);

        // Get camera stream
        const stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: request.facingMode,
            width: { ideal: 640 },
            height: { ideal: 480 },
          },
          audio: false,
        });

        if (!mounted || !videoRef.current) return;

        videoRef.current.srcObject = stream;
        await videoRef.current.play();

        // Initialize Holistic
        const holistic = new Holistic({
          locateFile: file => {
            return `https://cdn.jsdelivr.net/npm/@mediapipe/holistic/${file}`;
          },
        });

        holistic.setOptions({
          modelComplexity: 1,
          smoothLandmarks: true,
          enableSegmentation: false,
          smoothSegmentation: false,
          refineFaceLandmarks: true,
          minDetectionConfidence: 0.5,
          minTrackingConfidence: 0.5,
        });

        holistic.onResults(results => {
          if (mounted) {
            processResults(results);
          }
        });

        holisticRef.current = holistic;

        // Initialize camera feed
        const camera = new Camera(videoRef.current, {
          onFrame: async () => {
            if (holisticRef.current && videoRef.current) {
              await holisticRef.current.send({ image: videoRef.current });
            }
          },
          width: 640,
          height: 480,
        });

        cameraRef.current = camera;
        await camera.start();

        setIsLoading(false);
        console.log('[BodyMimicCapture] Initialized successfully');
      } catch (err: any) {
        console.error('[BodyMimicCapture] Initialization error:', err);
        setError(err.message || t('chat.failedToStartCamera'));
        setIsLoading(false);
      }
    };

    initHolistic();

    return () => {
      mounted = false;

      // Cleanup
      if (cameraRef.current) {
        cameraRef.current.stop();
        cameraRef.current = null;
      }

      if (holisticRef.current) {
        holisticRef.current.close();
        holisticRef.current = null;
      }

      if (videoRef.current?.srcObject) {
        const tracks = (videoRef.current.srcObject as MediaStream).getTracks();
        tracks.forEach(track => track.stop());
        videoRef.current.srcObject = null;
      }

      console.log('[BodyMimicCapture] Cleanup complete');
    };
  }, [processResults, request.facingMode, t]);

  if (error) {
    return (
      <div className="body-mimic-error" style={{ color: 'red', padding: '8px' }}>
        {t('chat.bodyMimic.cameraErrorWithReason', { error })}
      </div>
    );
  }

  return (
    <div className="body-mimic-capture" style={{ display: showPreview ? 'block' : 'none' }}>
      <video
        ref={videoRef}
        style={{
          width: showPreview ? '160px' : '1px',
          height: showPreview ? '120px' : '1px',
          position: showPreview ? 'relative' : 'absolute',
          opacity: showPreview ? 1 : 0,
          pointerEvents: 'none',
          transform: request.facingMode === 'user' ? 'scaleX(-1)' : 'none',
        }}
        playsInline
        muted
      />
      {isLoading && showPreview && (
        <div style={{ fontSize: '12px', color: '#888' }}>
          {t('chat.bodyMimic.loadingMotionCapture')}
        </div>
      )}
    </div>
  );
}

export default BodyMimicCapture;

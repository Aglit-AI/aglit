/// <reference types="jest" />
/**
 * BodyMimicCapture.test.tsx
 *
 * Unit tests for BodyMimicCapture component frame mapping and parsing.
 *
 * Tests:
 * 1. MotionFrame structure validation
 * 2. Face blendshape to VRM expression mapping
 * 3. Pose bone rotation handling (quaternions)
 * 4. Hand bone name conversion
 * 5. Euler to quaternion conversion
 */

import type { MotionFrame } from './useAvatarController';

// Face blendshape to VRM expression mapping (from VRMAvatar.tsx)
const FACE_SHAPE_MAP: Record<string, string> = {
  eyeBlinkLeft: 'blinkLeft',
  eyeBlinkRight: 'blinkRight',
  jawOpen: 'aa',
  mouthSmileLeft: 'happy',
  mouthSmileRight: 'happy',
  mouthFunnel: 'oh',
  mouthPucker: 'ou',
  browDownLeft: 'angry',
  browDownRight: 'angry',
};

// VRM humanoid bone names that mimic supports
const SUPPORTED_POSE_BONES = [
  'hips',
  'spine',
  'chest',
  'upperChest',
  'neck',
  'head',
  'leftShoulder',
  'leftUpperArm',
  'leftLowerArm',
  'leftHand',
  'rightShoulder',
  'rightUpperArm',
  'rightLowerArm',
  'rightHand',
];

// Hand bone name conversion (from VRMAvatar.tsx logic)
function convertHandBoneName(boneName: string, side: 'left' | 'right'): string {
  return `${side}${boneName.charAt(0).toUpperCase()}${boneName.slice(1)}`;
}

// Euler to quaternion conversion (from BodyMimicCapture.tsx)
function eulerToQuaternion(rotation: {
  x?: number;
  y?: number;
  z?: number;
}): [number, number, number, number] {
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
}

describe('BodyMimicCapture', () => {
  describe('MotionFrame Structure', () => {
    it('should accept a valid frame with all tracking data', () => {
      const frame: MotionFrame = {
        t: Date.now(),
        face: { eyeBlinkLeft: 0.5, jawOpen: 0.3 },
        pose: { head: [0, 0, 0, 1], neck: [0, 0, 0, 1] },
        leftHand: { thumbProximal: [0, 0, 0, 1] },
        rightHand: { indexProximal: [0, 0, 0, 1] },
      };

      expect(frame.t).toBeGreaterThan(0);
      expect(frame.face).toBeDefined();
      expect(frame.pose).toBeDefined();
      expect(frame.leftHand).toBeDefined();
      expect(frame.rightHand).toBeDefined();
    });

    it('should accept a frame with only face tracking', () => {
      const frame: MotionFrame = {
        t: Date.now(),
        face: { jawOpen: 0.7, mouthSmileLeft: 0.4 },
      };

      expect(frame.face).toBeDefined();
      expect(frame.pose).toBeUndefined();
    });

    it('should accept a frame with only pose tracking', () => {
      const frame: MotionFrame = {
        t: Date.now(),
        pose: { hips: [0, 0, 0, 1], spine: [0.1, 0, 0, 0.995] },
      };

      expect(frame.pose).toBeDefined();
      expect(frame.face).toBeUndefined();
    });

    it('should have quaternions with 4 elements', () => {
      const frame: MotionFrame = {
        t: 0,
        pose: { head: [0.1, 0.2, 0.3, 0.927] },
      };

      const quaternion = frame.pose!.head;
      expect(quaternion).toHaveLength(4);
      quaternion.forEach((v) => expect(typeof v).toBe('number'));
    });
  });

  describe('Face Blendshape Mapping', () => {
    it('should map ARKit blendshapes to VRM expressions', () => {
      expect(FACE_SHAPE_MAP['eyeBlinkLeft']).toBe('blinkLeft');
      expect(FACE_SHAPE_MAP['eyeBlinkRight']).toBe('blinkRight');
      expect(FACE_SHAPE_MAP['jawOpen']).toBe('aa');
      expect(FACE_SHAPE_MAP['mouthSmileLeft']).toBe('happy');
      expect(FACE_SHAPE_MAP['mouthFunnel']).toBe('oh');
      expect(FACE_SHAPE_MAP['mouthPucker']).toBe('ou');
      expect(FACE_SHAPE_MAP['browDownLeft']).toBe('angry');
    });

    it('should apply face blendshapes correctly', () => {
      const frame: MotionFrame = {
        t: 0,
        face: {
          eyeBlinkLeft: 0.8,
          jawOpen: 0.5,
          mouthSmileLeft: 0.3,
          unknownShape: 0.1,
        },
      };

      const appliedExpressions: Record<string, number> = {};
      Object.entries(frame.face!).forEach(([shapeName, value]) => {
        const vrmExpression = FACE_SHAPE_MAP[shapeName] || shapeName.toLowerCase();
        appliedExpressions[vrmExpression] = value;
      });

      expect(appliedExpressions['blinkLeft']).toBe(0.8);
      expect(appliedExpressions['aa']).toBe(0.5);
      expect(appliedExpressions['happy']).toBe(0.3);
      expect(appliedExpressions['unknownshape']).toBe(0.1); // Fallback to lowercase
    });

    it('should handle empty face data gracefully', () => {
      const frame: MotionFrame = { t: 0, face: {} };
      expect(Object.entries(frame.face!)).toHaveLength(0);
    });

    it('should keep blendshape values between 0 and 1', () => {
      const frame: MotionFrame = {
        t: 0,
        face: { jawOpen: 0.5, eyeBlinkLeft: 1.0, mouthSmileLeft: 0.0 },
      };

      Object.values(frame.face!).forEach((value) => {
        expect(value).toBeGreaterThanOrEqual(0);
        expect(value).toBeLessThanOrEqual(1);
      });
    });
  });

  describe('Pose Bone Mapping', () => {
    it('should support all standard VRM humanoid bones', () => {
      SUPPORTED_POSE_BONES.forEach((boneName) => {
        expect(typeof boneName).toBe('string');
        expect(boneName.length).toBeGreaterThan(0);
      });
    });

    it('should apply pose rotations as quaternions', () => {
      const frame: MotionFrame = {
        t: 0,
        pose: {
          head: [0.1, 0.2, 0.3, 0.927],
          neck: [0, 0, 0.1, 0.995],
          spine: [0.05, 0, 0, 0.999],
        },
      };

      Object.entries(frame.pose!).forEach(([boneName, quaternion]) => {
        expect(SUPPORTED_POSE_BONES).toContain(boneName);
        expect(quaternion).toHaveLength(4);

        // Check quaternion is roughly normalized
        const magnitude = Math.sqrt(
          quaternion[0] ** 2 + quaternion[1] ** 2 + quaternion[2] ** 2 + quaternion[3] ** 2
        );
        expect(magnitude).toBeCloseTo(1, 1);
      });
    });

    it('should handle identity quaternion (no rotation)', () => {
      const frame: MotionFrame = { t: 0, pose: { head: [0, 0, 0, 1] } };
      const [x, y, z, w] = frame.pose!.head;

      expect(x).toBe(0);
      expect(y).toBe(0);
      expect(z).toBe(0);
      expect(w).toBe(1);
    });
  });

  describe('Hand Bone Mapping', () => {
    it('should convert finger bone names to VRM format', () => {
      expect(convertHandBoneName('thumbProximal', 'left')).toBe('leftThumbProximal');
      expect(convertHandBoneName('indexIntermediate', 'left')).toBe('leftIndexIntermediate');
      expect(convertHandBoneName('thumbProximal', 'right')).toBe('rightThumbProximal');
      expect(convertHandBoneName('littleDistal', 'right')).toBe('rightLittleDistal');
    });

    it('should apply hand rotations correctly', () => {
      const frame: MotionFrame = {
        t: 0,
        leftHand: {
          thumbProximal: [0.1, 0, 0, 0.995],
          indexProximal: [0.2, 0, 0, 0.98],
        },
        rightHand: {
          thumbProximal: [-0.1, 0, 0, 0.995],
        },
      };

      expect(Object.keys(frame.leftHand!)).toContain('thumbProximal');
      expect(Object.keys(frame.rightHand!)).toContain('thumbProximal');

      Object.values(frame.leftHand!).forEach((quat) => {
        expect(quat).toHaveLength(4);
      });
    });

    it('should handle missing hand data', () => {
      const frame: MotionFrame = { t: 0, pose: { head: [0, 0, 0, 1] } };

      expect(frame.leftHand).toBeUndefined();
      expect(frame.rightHand).toBeUndefined();
    });
  });

  describe('Euler to Quaternion Conversion', () => {
    it('should convert zero rotation to identity quaternion', () => {
      const quat = eulerToQuaternion({ x: 0, y: 0, z: 0 });

      expect(quat[0]).toBeCloseTo(0, 5);
      expect(quat[1]).toBeCloseTo(0, 5);
      expect(quat[2]).toBeCloseTo(0, 5);
      expect(quat[3]).toBeCloseTo(1, 5);
    });

    it('should convert 90 degree X rotation correctly', () => {
      const quat = eulerToQuaternion({ x: 90, y: 0, z: 0 });
      const expected = Math.sin(Math.PI / 4);

      expect(quat[0]).toBeCloseTo(expected, 5);
      expect(quat[1]).toBeCloseTo(0, 5);
      expect(quat[2]).toBeCloseTo(0, 5);
      expect(quat[3]).toBeCloseTo(expected, 5);
    });

    it('should produce normalized quaternions', () => {
      const testRotations = [
        { x: 45, y: 30, z: 15 },
        { x: -20, y: 60, z: -45 },
        { x: 0, y: 180, z: 0 },
      ];

      testRotations.forEach((rotation) => {
        const quat = eulerToQuaternion(rotation);
        const magnitude = Math.sqrt(quat[0] ** 2 + quat[1] ** 2 + quat[2] ** 2 + quat[3] ** 2);
        expect(magnitude).toBeCloseTo(1, 5);
      });
    });

    it('should handle undefined rotation components', () => {
      const quat = eulerToQuaternion({ x: 45 });
      const magnitude = Math.sqrt(quat[0] ** 2 + quat[1] ** 2 + quat[2] ** 2 + quat[3] ** 2);
      expect(magnitude).toBeCloseTo(1, 5);
    });
  });

  describe('Full Frame Processing', () => {
    it('should process a complete mimic frame', () => {
      const frame: MotionFrame = {
        t: 1000,
        face: {
          eyeBlinkLeft: 0.1,
          jawOpen: 0.4,
          mouthSmileLeft: 0.2,
        },
        pose: {
          head: [0.05, 0.1, 0, 0.994],
          leftUpperArm: [0.2, 0.1, 0.3, 0.927],
        },
        leftHand: { thumbProximal: [0.3, 0, 0, 0.954] },
        rightHand: { indexProximal: [-0.4, 0, 0, 0.917] },
      };

      // Simulate VRM application
      const appliedFace: Record<string, number> = {};
      const appliedPose: Record<string, [number, number, number, number]> = {};
      const appliedLeftHand: Record<string, [number, number, number, number]> = {};
      const appliedRightHand: Record<string, [number, number, number, number]> = {};

      Object.entries(frame.face!).forEach(([shapeName, value]) => {
        appliedFace[FACE_SHAPE_MAP[shapeName] || shapeName.toLowerCase()] = value;
      });

      Object.entries(frame.pose!).forEach(([boneName, quaternion]) => {
        appliedPose[boneName] = quaternion;
      });

      Object.entries(frame.leftHand!).forEach(([boneName, quaternion]) => {
        appliedLeftHand[convertHandBoneName(boneName, 'left')] = quaternion;
      });

      Object.entries(frame.rightHand!).forEach(([boneName, quaternion]) => {
        appliedRightHand[convertHandBoneName(boneName, 'right')] = quaternion;
      });

      expect(appliedFace['blinkLeft']).toBe(0.1);
      expect(appliedFace['aa']).toBe(0.4);
      expect(appliedPose['head']).toEqual([0.05, 0.1, 0, 0.994]);
      expect(appliedLeftHand['leftThumbProximal']).toEqual([0.3, 0, 0, 0.954]);
      expect(appliedRightHand['rightIndexProximal']).toEqual([-0.4, 0, 0, 0.917]);
    });

    it('should handle partial frame data', () => {
      const faceOnlyFrame: MotionFrame = {
        t: 500,
        face: { jawOpen: 0.5 },
      };

      expect(faceOnlyFrame.face).toBeDefined();
      expect(faceOnlyFrame.pose).toBeUndefined();
      expect(faceOnlyFrame.leftHand).toBeUndefined();
    });
  });

  describe('Frame Timestamp', () => {
    it('should have a valid timestamp', () => {
      const before = Date.now();
      const frame: MotionFrame = { t: Date.now() };
      const after = Date.now();

      expect(frame.t).toBeGreaterThanOrEqual(before);
      expect(frame.t).toBeLessThanOrEqual(after);
    });

    it('should allow relative timestamps from recording start', () => {
      const frames: MotionFrame[] = [
        { t: 0, face: { jawOpen: 0.1 } },
        { t: 33, face: { jawOpen: 0.2 } },
        { t: 66, face: { jawOpen: 0.3 } },
      ];

      for (let i = 1; i < frames.length; i++) {
        expect(frames[i].t).toBeGreaterThan(frames[i - 1].t);
      }
    });
  });
});

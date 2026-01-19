import { getAssetPath } from '@/utils/assets';

import { VRM, VRMHumanBoneName } from '@pixiv/three-vrm';
import * as THREE from 'three';
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js';

// ========== GLOBAL ANIMATION CACHE ==========
// Cache loaded FBX animation clips to avoid reloading on re-mount
const animationCache = new Map<string, THREE.AnimationClip>();
const animationLoadPromises = new Map<string, Promise<THREE.AnimationClip | null>>();

// Animation file paths (relative to public folder, without leading slash for getAssetPath)
// Note: 'idle' is NOT included - we use procedural idle pose instead
const ANIMATION_FILES: Record<string, string> = {
  walk: 'models/walking.fbx',
  walking: 'models/walking.fbx',
  greeting: 'models/greeting.fbx',
  wave: 'models/greeting.fbx',
  dance: 'models/samba_dancing.fbx',
  celebrate: 'models/samba_dancing.fbx', // Same as dance
  nod: 'models/head_nod_yes.fbx',
  head_nod_yes: 'models/head_nod_yes.fbx',
  shake_head: 'models/shake_head_no.fbx',
  shake_head_no: 'models/shake_head_no.fbx',
  arm_stretching: 'models/arm_stretching.fbx',
  neck_stretching: 'models/neck_stretching.fbx',
  running: 'models/running.fbx',
  typing: 'models/typing.fbx',
  thinking: 'models/thinking.fbx',
  listening: 'models/listening.fbx',
};

// Mixamo to VRM bone mapping
const MIXAMO_VRM_RIG_MAP: Record<string, string> = {
  mixamorigHips: 'hips',
  mixamorigSpine: 'spine',
  mixamorigSpine1: 'chest',
  mixamorigSpine2: 'upperChest',
  mixamorigNeck: 'neck',
  mixamorigHead: 'head',
  mixamorigLeftShoulder: 'leftShoulder',
  mixamorigLeftArm: 'leftUpperArm',
  mixamorigLeftForeArm: 'leftLowerArm',
  mixamorigLeftHand: 'leftHand',
  mixamorigRightShoulder: 'rightShoulder',
  mixamorigRightArm: 'rightUpperArm',
  mixamorigRightForeArm: 'rightLowerArm',
  mixamorigRightHand: 'rightHand',
  mixamorigLeftUpLeg: 'leftUpperLeg',
  mixamorigLeftLeg: 'leftLowerLeg',
  mixamorigLeftFoot: 'leftFoot',
  mixamorigLeftToeBase: 'leftToes',
  mixamorigRightUpLeg: 'rightUpperLeg',
  mixamorigRightLeg: 'rightLowerLeg',
  mixamorigRightFoot: 'rightFoot',
  mixamorigRightToeBase: 'rightToes',
};

/**
 * Convert Mixamo FBX animation to VRM-compatible animation clip
 */
function loadMixamoAnimationStatic(fbxAsset: THREE.Group, vrm: VRM): THREE.AnimationClip | null {
  const clip =
    THREE.AnimationClip.findByName(fbxAsset.animations, 'mixamo.com') || fbxAsset.animations[0];
  if (!clip) return null;

  const tracks: THREE.KeyframeTrack[] = [];
  const restRotationInverse = new THREE.Quaternion();
  const parentRestWorldRotation = new THREE.Quaternion();
  const isVrm0 = vrm.meta?.metaVersion !== '1';

  clip.tracks.forEach(track => {
    const trackSplitted = track.name.split('.');
    const mixamoRigName = trackSplitted[0];
    const vrmBoneName = MIXAMO_VRM_RIG_MAP[mixamoRigName];
    if (!vrmBoneName) return;

    const vrmBoneNode = vrm.humanoid?.getNormalizedBoneNode(vrmBoneName as VRMHumanBoneName);
    const vrmNodeName = vrmBoneNode?.name;
    const mixamoRigNode = fbxAsset.getObjectByName(mixamoRigName);

    if (!vrmNodeName || !mixamoRigNode) return;

    const propertyName = trackSplitted[1];

    mixamoRigNode.getWorldQuaternion(restRotationInverse).invert();
    if (mixamoRigNode.parent) {
      mixamoRigNode.parent.getWorldQuaternion(parentRestWorldRotation);
    }

    if (track instanceof THREE.QuaternionKeyframeTrack) {
      const values = track.values.map((v, i) => (isVrm0 ? -v : v) * (i % 2 === 0 ? -1 : 1));

      const newTrack = new THREE.QuaternionKeyframeTrack(
        `${vrmNodeName}.${propertyName}`,
        [...track.times],
        values
      );
      tracks.push(newTrack);
    } else if (track instanceof THREE.VectorKeyframeTrack) {
      // Position track - scale from Mixamo to VRM
      if (propertyName === 'position') {
        const scale = 0.01;
        const values = track.values.map(v => v * scale);
        const newTrack = new THREE.VectorKeyframeTrack(
          `${vrmNodeName}.${propertyName}`,
          [...track.times],
          values
        );
        tracks.push(newTrack);
      }
    }
  });

  return new THREE.AnimationClip(clip.name, clip.duration, tracks);
}

/**
 * Preload an animation into cache. Call this early (e.g., during VRM preload).
 */
export async function preloadAnimation(animationName: string, vrm?: VRM): Promise<boolean> {
  const cacheKey = animationName;
  if (animationCache.has(cacheKey)) {
    return true;
  }

  // Check if already loading
  const existingPromise = animationLoadPromises.get(cacheKey);
  if (existingPromise) {
    const result = await existingPromise;
    return result !== null;
  }

  const relativePath = ANIMATION_FILES[animationName];
  if (!relativePath) {
    return false;
  }

  const url = getAssetPath(relativePath);

  const loadPromise = new Promise<THREE.AnimationClip | null>(resolve => {
    const loader = new FBXLoader();
    loader.load(
      url,
      fbx => {
        // If we have a VRM, convert to VRM-compatible clip
        if (vrm) {
          const clip = loadMixamoAnimationStatic(fbx, vrm);
          if (clip) {
            animationCache.set(cacheKey, clip);
            resolve(clip);
            return;
          }
        }
        // No VRM or conversion failed - store raw clip for later conversion
        const rawClip =
          THREE.AnimationClip.findByName(fbx.animations, 'mixamo.com') || fbx.animations[0];
        if (rawClip) {
          animationCache.set(cacheKey, rawClip);
          resolve(rawClip);
        } else {
          resolve(null);
        }
      },
      undefined,
      () => {
        resolve(null);
      }
    );
  });

  animationLoadPromises.set(cacheKey, loadPromise);
  const result = await loadPromise;
  animationLoadPromises.delete(cacheKey);
  return result !== null;
}

/**
 * Get cached animation clip if available
 */
export function getCachedAnimation(animationName: string): THREE.AnimationClip | null {
  return animationCache.get(animationName) ?? null;
}

/**
 * Add an animation to the global cache
 */
export function setCachedAnimation(animationName: string, clip: THREE.AnimationClip): void {
  animationCache.set(animationName, clip);
}

/**
 * Clear animation cache
 */
export function clearAnimationCache(): void {
  animationCache.clear();
}

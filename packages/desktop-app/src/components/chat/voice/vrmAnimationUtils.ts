import { getAssetPath } from '@/utils/assets';

import { VRM, VRMHumanBoneName } from '@pixiv/three-vrm';
import * as THREE from 'three';

import { ANIMATION_FILES, MIXAMO_VRM_RIG_MAP } from './vrmConstants';

export function getAnimationUrl(animation: string): string | null {
  const relativePath = ANIMATION_FILES[animation];
  if (!relativePath) return null;
  return getAssetPath(relativePath);
}

export function loadMixamoAnimation(
  fbxAsset: THREE.Group,
  vrm: VRM
): THREE.AnimationClip | null {
  const clip =
    THREE.AnimationClip.findByName(fbxAsset.animations, 'mixamo.com') || fbxAsset.animations[0];
  if (!clip) return null;

  const tracks: THREE.KeyframeTrack[] = [];
  const restRotationInverse = new THREE.Quaternion();
  const parentRestWorldRotation = new THREE.Quaternion();
  const quat = new THREE.Quaternion();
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
      const values = track.values.slice();
      for (let i = 0; i < values.length; i += 4) {
        quat.fromArray(values, i);
        quat.premultiply(parentRestWorldRotation).multiply(restRotationInverse);
        quat.toArray(values, i);
      }

      tracks.push(
        new THREE.QuaternionKeyframeTrack(
          `${vrmNodeName}.${propertyName}`,
          track.times,
          values.map((value, i) => (isVrm0 && i % 2 === 0 ? -value : value))
        )
      );
    }
  });

  return new THREE.AnimationClip('vrmAnimation', clip.duration, tracks);
}

import * as THREE from 'three';

const FLOOR_PREFIXES = ['office-floor', 'office-rug'];
const WALL_HINTS = ['wall', 'door'];
const EPSILON = 1e-6;

export interface ResolveAvatarCollisionOptions {
  currentPosition: THREE.Vector3;
  desiredPosition: THREE.Vector3;
  avatarRadius: number;
  avatarHeight: number;
  spawnedObjects: Map<string, THREE.Object3D>;
  heldObjectId?: string | null;
}

const tmpBox = new THREE.Box3();
const tmpSize = new THREE.Vector3();

function shouldSkipCollider(id: string, object: THREE.Object3D, heldObjectId?: string | null): boolean {
  if (!object.visible) return true;
  if (heldObjectId && id === heldObjectId) return true;
  if (FLOOR_PREFIXES.some(prefix => id.startsWith(prefix))) return true;

  const spawnedType = typeof object.userData?.spawnedType === 'string' ? object.userData.spawnedType : '';
  if (spawnedType === 'plane' && !WALL_HINTS.some(hint => id.includes(hint))) {
    return true;
  }

  tmpBox.setFromObject(object);
  if (!Number.isFinite(tmpBox.min.x) || !Number.isFinite(tmpBox.max.x)) {
    return true;
  }

  tmpBox.getSize(tmpSize);
  const maxSize = Math.max(tmpSize.x, tmpSize.y, tmpSize.z);
  return maxSize < 0.12;
}

function resolveAgainstAabb(
  targetX: number,
  targetZ: number,
  radius: number,
  box: THREE.Box3
): { x: number; z: number } {
  const closestX = Math.max(box.min.x, Math.min(targetX, box.max.x));
  const closestZ = Math.max(box.min.z, Math.min(targetZ, box.max.z));

  const dx = targetX - closestX;
  const dz = targetZ - closestZ;
  const distanceSq = dx * dx + dz * dz;
  const radiusSq = radius * radius;

  if (distanceSq >= radiusSq) {
    return { x: targetX, z: targetZ };
  }

  if (distanceSq > EPSILON) {
    const distance = Math.sqrt(distanceSq);
    const correction = (radius - distance) / distance;
    return {
      x: targetX + dx * correction,
      z: targetZ + dz * correction,
    };
  }

  // If the center is fully inside the collider, push to the nearest edge.
  const pushLeft = Math.abs(targetX - box.min.x);
  const pushRight = Math.abs(box.max.x - targetX);
  const pushDown = Math.abs(targetZ - box.min.z);
  const pushUp = Math.abs(box.max.z - targetZ);
  const minPush = Math.min(pushLeft, pushRight, pushDown, pushUp);

  if (minPush === pushLeft) {
    return { x: box.min.x - radius, z: targetZ };
  }
  if (minPush === pushRight) {
    return { x: box.max.x + radius, z: targetZ };
  }
  if (minPush === pushDown) {
    return { x: targetX, z: box.min.z - radius };
  }
  return { x: targetX, z: box.max.z + radius };
}

export function resolveAvatarCollisionXZ({
  currentPosition,
  desiredPosition,
  avatarRadius,
  avatarHeight,
  spawnedObjects,
  heldObjectId,
}: ResolveAvatarCollisionOptions): { x: number; z: number } {
  let targetX = desiredPosition.x;
  let targetZ = desiredPosition.z;
  const avatarMinY = currentPosition.y;
  const avatarMaxY = avatarMinY + avatarHeight;

  for (let iteration = 0; iteration < 3; iteration += 1) {
    let adjustedThisPass = false;

    for (const [id, object] of spawnedObjects.entries()) {
      if (shouldSkipCollider(id, object, heldObjectId)) {
        continue;
      }

      tmpBox.setFromObject(object);
      if (tmpBox.max.y < avatarMinY || tmpBox.min.y > avatarMaxY) {
        continue;
      }

      const resolved = resolveAgainstAabb(targetX, targetZ, avatarRadius, tmpBox);
      if (resolved.x !== targetX || resolved.z !== targetZ) {
        targetX = resolved.x;
        targetZ = resolved.z;
        adjustedThisPass = true;
      }
    }

    if (!adjustedThisPass) {
      break;
    }
  }

  return { x: targetX, z: targetZ };
}

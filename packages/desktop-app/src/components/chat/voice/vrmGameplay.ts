import * as THREE from 'three';

const NON_PICKUP_OBJECT_PREFIXES = [
  'office-floor',
  'office-back-wall',
  'office-side-wall',
  'office-window',
  'office-window-frame',
  'office-rear-window',
  'office-rear-window-frame',
  'office-rug',
  'office-desk',
  'office-monitor',
  'office-monitor-stand',
  'office-bookshelf',
  'office-door',
];

const NON_INTERACTIVE_OBJECT_PREFIXES = [
  'office-floor',
  'office-back-wall',
  'office-side-wall',
  'office-rug',
];

export const JUMP_TAKEOFF_SPEED = 3.1;
export const JUMP_GRAVITY = 8.6;
export const INTERACTION_DISTANCE = 1.2;
export const INTERACTION_PULSE_DURATION_MS = 420;

export interface GameplayFlags {
  pickable: boolean;
  interactable: boolean;
}

export function getSpawnedRootIdFromObject(object: THREE.Object3D | null): string | null {
  let node: THREE.Object3D | null = object;
  while (node) {
    if (typeof node.userData?.spawnedRootId === 'string') {
      return node.userData.spawnedRootId;
    }
    node = node.parent;
  }
  return null;
}

export function getObjectMaterials(root: THREE.Object3D): THREE.Material[] {
  const materials: THREE.Material[] = [];
  root.traverse(node => {
    if (!(node as THREE.Mesh).isMesh) return;
    const mesh = node as THREE.Mesh;
    if (!mesh.material) return;
    if (Array.isArray(mesh.material)) {
      materials.push(...mesh.material);
    } else {
      materials.push(mesh.material);
    }
  });
  return materials;
}

export function getGameplayFlags(id: string, objConfig: any): GameplayFlags {
  const nonPickable = NON_PICKUP_OBJECT_PREFIXES.some(prefix => id.startsWith(prefix));
  const nonInteractive = NON_INTERACTIVE_OBJECT_PREFIXES.some(prefix => id.startsWith(prefix));
  const pickableOverride =
    typeof objConfig?.pickable === 'boolean' ? objConfig.pickable : undefined;
  const interactableOverride =
    typeof objConfig?.interactable === 'boolean' ? objConfig.interactable : undefined;

  const pickable = pickableOverride ?? (!nonPickable && objConfig?.type !== 'plane');
  const interactable = interactableOverride ?? !nonInteractive;
  return { pickable, interactable };
}

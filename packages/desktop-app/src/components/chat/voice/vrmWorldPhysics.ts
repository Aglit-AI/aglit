import * as THREE from 'three';

const FLOOR_PREFIXES = ['office-floor', 'office-rug'];
const WALL_HINTS = ['wall', 'door'];
const MIN_COLLIDER_SIZE = 0.12;
const EPSILON = 1e-6;

type RapierModule = typeof import('@dimforge/rapier3d-compat');
type RapierWorld = import('@dimforge/rapier3d-compat').World;
type RapierCollider = import('@dimforge/rapier3d-compat').Collider;
type RapierController = import('@dimforge/rapier3d-compat').KinematicCharacterController;

interface StaticColliderEntry {
  collider: RapierCollider;
  fingerprint: string;
}

export interface AvatarWorldPhysicsOptions {
  avatarRadius: number;
  avatarHeight: number;
}

export interface SyncWorldCollidersOptions {
  spawnedObjects: Map<string, THREE.Object3D>;
  heldObjectId?: string | null;
}

export interface AvatarWorldMoveOptions {
  currentX: number;
  currentZ: number;
  deltaX: number;
  deltaZ: number;
}

export interface AvatarWorldMoveResult {
  x: number;
  z: number;
  blocked: boolean;
}

const tmpBox = new THREE.Box3();
const tmpSize = new THREE.Vector3();
const tmpCenter = new THREE.Vector3();

function shouldSkipCollider(
  id: string,
  object: THREE.Object3D,
  heldObjectId?: string | null
): boolean {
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
  return maxSize < MIN_COLLIDER_SIZE;
}

function getColliderFingerprint(object: THREE.Object3D): string {
  tmpBox.setFromObject(object);
  return [
    tmpBox.min.x.toFixed(3),
    tmpBox.min.y.toFixed(3),
    tmpBox.min.z.toFixed(3),
    tmpBox.max.x.toFixed(3),
    tmpBox.max.y.toFixed(3),
    tmpBox.max.z.toFixed(3),
  ].join('|');
}

export class AvatarWorldPhysics {
  private readonly avatarRadius: number;
  private readonly avatarHeight: number;
  private readonly avatarCenterY: number;
  private readonly staticColliders = new Map<string, StaticColliderEntry>();
  private rapier: RapierModule | null = null;
  private world: RapierWorld | null = null;
  private controller: RapierController | null = null;
  private avatarCollider: RapierCollider | null = null;
  private initPromise: Promise<void> | null = null;
  private initFailed = false;
  private warnedInitFailure = false;

  constructor(options: AvatarWorldPhysicsOptions) {
    this.avatarRadius = options.avatarRadius;
    this.avatarHeight = options.avatarHeight;
    this.avatarCenterY = Math.max(this.avatarRadius + EPSILON, this.avatarHeight * 0.5);
  }

  isReady(): boolean {
    return Boolean(this.rapier && this.world && this.controller && this.avatarCollider);
  }

  ensureInitialized(): void {
    if (this.isReady() || this.initFailed || this.initPromise) {
      return;
    }

    this.initPromise = (async () => {
      try {
        const rapier = (await import('@dimforge/rapier3d-compat')) as RapierModule;
        await rapier.init();

        const world = new rapier.World({ x: 0, y: -9.81, z: 0 });
        world.timestep = 1 / 60;

        const controller = world.createCharacterController(0.02);
        controller.setSlideEnabled(true);
        controller.enableAutostep(0.28, 0.14, true);
        controller.enableSnapToGround(0.18);
        controller.setMaxSlopeClimbAngle(Math.PI * 0.45);
        controller.setMinSlopeSlideAngle(Math.PI * 0.65);
        controller.setApplyImpulsesToDynamicBodies(false);

        const halfHeight = Math.max(0.02, this.avatarHeight * 0.5 - this.avatarRadius);
        const avatarColliderDesc = rapier.ColliderDesc.capsule(halfHeight, this.avatarRadius)
          .setTranslation(0, this.avatarCenterY, 0)
          .setActiveCollisionTypes(rapier.ActiveCollisionTypes.ALL)
          .setFriction(0.8)
          .setRestitution(0);

        const avatarCollider = world.createCollider(avatarColliderDesc);
        world.updateSceneQueries();

        this.rapier = rapier;
        this.world = world;
        this.controller = controller;
        this.avatarCollider = avatarCollider;
      } catch (error) {
        this.initFailed = true;
        if (!this.warnedInitFailure) {
          this.warnedInitFailure = true;
          console.warn('[VRMAvatar] Rapier world init failed, using fallback collision.', error);
        }
      } finally {
        this.initPromise = null;
      }
    })();
  }

  syncStaticColliders({ spawnedObjects, heldObjectId }: SyncWorldCollidersOptions): boolean {
    this.ensureInitialized();
    if (!this.isReady()) {
      return false;
    }

    const rapier = this.rapier!;
    const world = this.world!;
    const aliveIds = new Set<string>();

    spawnedObjects.forEach((object, id) => {
      if (shouldSkipCollider(id, object, heldObjectId)) {
        return;
      }

      const fingerprint = getColliderFingerprint(object);
      aliveIds.add(id);
      const existing = this.staticColliders.get(id);
      if (existing?.fingerprint === fingerprint && existing.collider.isValid()) {
        return;
      }

      if (existing?.collider?.isValid()) {
        world.removeCollider(existing.collider, false);
      }

      tmpBox.setFromObject(object);
      tmpBox.getSize(tmpSize);
      tmpBox.getCenter(tmpCenter);

      const colliderDesc = rapier.ColliderDesc.cuboid(
        Math.max(0.01, tmpSize.x * 0.5),
        Math.max(0.01, tmpSize.y * 0.5),
        Math.max(0.01, tmpSize.z * 0.5)
      )
        .setTranslation(tmpCenter.x, tmpCenter.y, tmpCenter.z)
        .setActiveCollisionTypes(rapier.ActiveCollisionTypes.ALL)
        .setFriction(0.85)
        .setRestitution(0);

      const collider = world.createCollider(colliderDesc);
      this.staticColliders.set(id, { collider, fingerprint });
    });

    for (const [id, entry] of this.staticColliders.entries()) {
      if (aliveIds.has(id)) continue;
      if (entry.collider.isValid()) {
        world.removeCollider(entry.collider, false);
      }
      this.staticColliders.delete(id);
    }

    world.updateSceneQueries();
    return true;
  }

  moveAvatar({ currentX, currentZ, deltaX, deltaZ }: AvatarWorldMoveOptions): AvatarWorldMoveResult | null {
    this.ensureInitialized();
    if (!this.isReady()) {
      return null;
    }

    const rapier = this.rapier!;
    const world = this.world!;
    const controller = this.controller!;
    const avatarCollider = this.avatarCollider!;
    const desiredLength = Math.hypot(deltaX, deltaZ);

    avatarCollider.setTranslation(rapier.VectorOps.new(currentX, this.avatarCenterY, currentZ));
    world.updateSceneQueries();

    controller.computeColliderMovement(
      avatarCollider,
      rapier.VectorOps.new(deltaX, 0, deltaZ),
      undefined,
      undefined,
      candidate => candidate.handle !== avatarCollider.handle
    );
    const movement = controller.computedMovement();
    const x = currentX + movement.x;
    const z = currentZ + movement.z;
    avatarCollider.setTranslation(rapier.VectorOps.new(x, this.avatarCenterY, z));
    world.updateSceneQueries();

    const actualLength = Math.hypot(movement.x, movement.z);
    const blocked =
      controller.numComputedCollisions() > 0 &&
      desiredLength > 0.0001 &&
      actualLength < desiredLength * 0.85;

    return { x, z, blocked };
  }

  dispose(): void {
    try {
      const world = this.world;
      if (world) {
        for (const [, entry] of this.staticColliders) {
          if (entry.collider.isValid()) {
            world.removeCollider(entry.collider, false);
          }
        }
      }
      this.staticColliders.clear();

      if (this.controller && world) {
        world.removeCharacterController(this.controller);
      }
    } catch {
      // Best effort cleanup.
    }

    try {
      this.world?.free();
    } catch {
      // ignore
    }

    this.rapier = null;
    this.world = null;
    this.controller = null;
    this.avatarCollider = null;
  }
}

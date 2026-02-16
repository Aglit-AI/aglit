import * as THREE from 'three';

export const AVATAR_BASE_ROTATION_Y = Math.PI / 4;
export const AVATAR_BASE_POSITION_Z = 0.3;
export const CAMERA_BASE_DISTANCE = 1.2;

const CAMERA_BASE_AZIMUTH = -2.364;
const CAMERA_BASE_POLAR = 1.5449;

export const getCameraOffset = (distance: number): THREE.Vector3 =>
  new THREE.Vector3().setFromSpherical(
    new THREE.Spherical(distance, CAMERA_BASE_POLAR, CAMERA_BASE_AZIMUTH)
  );

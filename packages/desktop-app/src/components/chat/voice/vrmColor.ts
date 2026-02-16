import * as THREE from 'three';

export function parseHexColor(hex: string): THREE.Color {
  const cleanHex = hex.replace(/^#/, '').replace(/^0x/i, '');
  return new THREE.Color(parseInt(cleanHex, 16));
}

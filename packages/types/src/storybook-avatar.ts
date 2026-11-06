export type AvatarFormat = 'image' | 'gif' | 'vrm';
export type AvatarSpriteSheet = { columns: number; rows: number; idleFrame: number; blinkFrames: number[] };
export type AvatarAsset = { name: string; format: AvatarFormat; url: string; talkingUrl?: string; spriteSheet?: AvatarSpriteSheet; mouth?: { x: number; y: number; width: number; height: number } };
export type AvatarClip = { name: string; url?: string; durationMs: number; motion: 'wave' | 'nod' | 'bounce' | 'none' };
export type StorybookSettings = { version: 1; avatar: AvatarAsset; background: { color: string; url?: string }; actions: AvatarClip[]; activeAction?: { name: string; at: number }; voice?: string };
export const STORYBOOK_AVATAR_PRESETS: readonly AvatarAsset[] = [
  { name: 'Lucas', format: 'gif', url: '/models/lucas-transparent-idle-v2.gif', mouth: { x: 52.7, y: 68.1, width: 6, height: 3 } },
  { name: 'Lucas · animated sprite', format: 'image', url: '/models/lucas-transparent-sheet-v2.png', spriteSheet: { columns: 2, rows: 1, idleFrame: 0, blinkFrames: [1] }, mouth: { x: 52.7, y: 68.1, width: 6, height: 3 } },
  { name: 'Lucas · portrait', format: 'image', url: '/models/lucas-transparent-v2.png', mouth: { x: 52.7, y: 68.1, width: 6, height: 3 } },
  { name: 'Lucas · original VRM', format: 'vrm', url: '/models/aglit-original.vrm' },
];
export const DEFAULT_STORYBOOK: StorybookSettings = { version: 1, avatar: { ...STORYBOOK_AVATAR_PRESETS[0] }, background: { color: '#e5d5b4', url: '/models/lucas-office-v1.png' }, actions: [] };
export type AvatarSpeech = { speaking: boolean; level: number | null; mouth: number };
export function mouthEnvelope(speaking: boolean, level: number | null, seconds: number): number {
  if (!speaking) return 0;
  if (level !== null && Number.isFinite(level)) return Math.min(1, Math.max(0, level * 3));
  // Native transports may supply speech start/end without output amplitude.
  return Math.max(0, (Math.sin(seconds * 23) + Math.sin(seconds * 11) * .45) * .45 + .2);
}

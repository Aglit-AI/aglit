import type { ProviderModelSettings } from './generated/tool-schemas';
import { generatedEmployeeVoiceGender } from './employee-persona-defaults';
import type { EmployeeVoiceGender } from './realtime-voice-selection';
export type AvatarFormat = 'image' | 'gif' | 'vrm';
export type AvatarSpriteSheet = { columns: number; rows: number; idleFrame: number; blinkFrames: number[] };
export type AvatarState = 'idle' | 'looking' | 'listening' | 'thinking' | 'happy' | 'frowning' | 'surprised';
export type AvatarStateAsset = { url: string; mouth?: { x: number; y: number; width: number; height: number } };
export type AvatarAsset = { name: string; format: AvatarFormat; url: string; talkingUrl?: string; states?: Partial<Record<AvatarState, AvatarStateAsset>>; spriteSheet?: AvatarSpriteSheet; mouth?: { x: number; y: number; width: number; height: number } };
export type AvatarClip = { name: string; url?: string; durationMs: number; motion: 'wave' | 'nod' | 'bounce' | 'none' };
export type AvatarSceneRect = { x: number; y: number; width: number; height: number };
export type AvatarBackgroundLayout = { url?: string; monitor?: AvatarSceneRect; character?: AvatarSceneRect };
export type AvatarBackground = AvatarBackgroundLayout & { color: string; mobile?: AvatarBackgroundLayout };
export type StorybookSettings = { version: 1; enabled?: boolean; avatar: AvatarAsset; background: AvatarBackground; actions: AvatarClip[]; activeAction?: { name: string; at: number }; voice?: string };
export const LUCAS_MALE_STATES: Partial<Record<AvatarState, AvatarStateAsset>> = {
  idle: { url: '/models/lucas-male-idle-v5.gif' },
  looking: { url: '/models/lucas-male-looking-v5.gif' },
  listening: { url: '/models/lucas-male-listening-v5.gif' },
  thinking: { url: '/models/lucas-male-thinking-v5.gif' },
  happy: { url: '/models/lucas-male-happy-v5.gif' },
  frowning: { url: '/models/lucas-male-frowning-v5.gif' },
  surprised: { url: '/models/lucas-male-surprised-v5.gif' },
};
export const LUCAS_FEMALE_STATES: Partial<Record<AvatarState, AvatarStateAsset>> = {
  idle: { url: '/models/lucas-female-idle-v5.gif' },
  looking: { url: '/models/lucas-female-looking-v5.gif' },
  listening: { url: '/models/lucas-female-listening-v5.gif' },
  thinking: { url: '/models/lucas-female-thinking-v5.gif' },
  happy: { url: '/models/lucas-female-happy-v5.gif' },
  frowning: { url: '/models/lucas-female-frowning-v5.gif' },
  surprised: { url: '/models/lucas-female-surprised-v5.gif' },
};
export const STORYBOOK_AVATAR_PRESETS: readonly AvatarAsset[] = [
  { name: 'Lucas', format: 'gif', url: '/models/lucas-male-idle-v5.gif', states: LUCAS_MALE_STATES, mouth: { x: 48.5, y: 38.1, width: 7, height: 2.2 } },
  { name: 'Lucas · female', format: 'gif', url: '/models/lucas-female-idle-v5.gif', states: LUCAS_FEMALE_STATES, mouth: { x: 44.4, y: 34.8, width: 7, height: 2.2 } },
  { name: 'Lucas · animated sprite', format: 'image', url: '/models/lucas-transparent-sheet-v2.png', spriteSheet: { columns: 2, rows: 1, idleFrame: 0, blinkFrames: [1] }, mouth: { x: 52.7, y: 68.1, width: 6, height: 3 } },
  { name: 'Lucas · portrait', format: 'image', url: '/models/lucas-transparent-v2.png', mouth: { x: 52.7, y: 68.1, width: 6, height: 3 } },
  { name: 'Lucas · original VRM', format: 'vrm', url: '/models/aglit-original.vrm' },
];
export const DEFAULT_STORYBOOK: StorybookSettings = { version: 1, avatar: { ...STORYBOOK_AVATAR_PRESETS[0] }, background: { color: '#edf4ff', url: '/models/lucas-office-monitor-landscape-v3.png', monitor: { x: 55.6, y: 26.3, width: 40, height: 29 }, character: { x: 13, y: 32, width: 31, height: 62 }, mobile: { url: '/models/lucas-office-monitor-portrait-v3.png', monitor: { x: 46.2, y: 26.8, width: 50, height: 21.8 }, character: { x: 10, y: 43, width: 31, height: 45 } } }, actions: [{ name: 'Happy', motion: 'bounce', durationMs: 1200 }, { name: 'Frown', motion: 'none', durationMs: 1600 }, { name: 'Surprised', motion: 'none', durationMs: 1200 }] };
export type AvatarSpeech = { speaking: boolean; level: number | null; mouth: number };
export function mouthEnvelope(speaking: boolean, level: number | null, seconds: number): number {
  if (!speaking) return 0;
  const amplitude = level !== null && Number.isFinite(level) ? Math.min(1, Math.max(0, level * 3)) : .85;
  // Actual output gates speech; articulation prevents a steady open vowel.
  const articulation = Math.min(1, Math.max(0, .5 + Math.sin(seconds * 24) * .4 + Math.sin(seconds * 43) * .15));
  return amplitude * articulation;
}
export function smoothMouthOpening(current: number, target: number, elapsedSeconds: number): number {
  const next = Math.min(1, Math.max(0, target));
  const previous = Math.min(1, Math.max(0, current));
  const dt = Math.min(.1, Math.max(0, elapsedSeconds));
  const timeConstant = next > previous ? .035 : .075;
  const value = previous + (next - previous) * (1 - Math.exp(-dt / timeConstant));
  return next === 0 && value < .01 ? 0 : value;
}

/** Custom avatars/voices remain persisted; these are only first-use defaults. */
export function defaultStorybookForEmployee(name?: string | null, voiceGender?: EmployeeVoiceGender | 'male' | 'female'): StorybookSettings {
  const gender = voiceGender ?? generatedEmployeeVoiceGender(name) ?? 'masculine';
  return {
    ...structuredClone(DEFAULT_STORYBOOK),
    avatar: gender === 'feminine' || gender === 'female'
      ? { name: 'Lucas · female', format: 'gif', url: '/models/lucas-female-idle-v5.gif', states: LUCAS_FEMALE_STATES, mouth: { x: 44.4, y: 34.8, width: 7, height: 2.2 } }
      : { ...STORYBOOK_AVATAR_PRESETS[0], name: 'Lucas · male' },
  };
}

/** Align untouched voice settings with the storybook fallback; saved selections win. */
export function withStorybookVoiceDefaults(name: string | null | undefined, settings?: ProviderModelSettings | null): ProviderModelSettings {
  if (settings?.voiceGender || settings?.realtimeVoice?.trim() || settings?.ttsVoice?.trim()) return { ...settings };
  return { ...settings, voiceGender: generatedEmployeeVoiceGender(name) === 'feminine' ? 'female' : 'male' };
}

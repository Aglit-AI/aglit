import type { StorybookSettings } from './avatarPresentation';

/** Older hosts returned their code-owned gray Lucas default without a configured flag. */
export function normalizeStorybookDefaults(
  state: StorybookSettings,
  configured: boolean | undefined,
  defaults: StorybookSettings
): StorybookSettings {
  if (configured === false) return structuredClone(defaults);
  if (configured === undefined &&
      state.avatar.url === '/models/lucas-transparent-idle-v2.gif' &&
      !state.background.url && state.background.color === '#d8dfd5') {
    return { ...state, background: { ...defaults.background } };
  }
  return state;
}

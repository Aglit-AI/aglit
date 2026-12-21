import { LUCAS_FEMALE_STATES, LUCAS_MALE_STATES, type StorybookSettings } from './avatarPresentation';

/** Older hosts returned their code-owned gray Lucas default without a configured flag. */
export function normalizeStorybookDefaults(
  state: StorybookSettings,
  configured: boolean | undefined,
  defaults: StorybookSettings
): StorybookSettings {
  if (['/models/lucas-office-v1.png', '/models/lucas-office-blue-v2.png'].includes(state.background.url ?? '') && !state.background.monitor) {
    state = { ...state, background: structuredClone(defaults.background) };
  }
  if (configured === false) return structuredClone(defaults);
  // The bundled original VRM preset was removed; a saved selection falls back to the default avatar.
  if (state.avatar.url === '/models/aglit-original.vrm') return { ...state, avatar: structuredClone(defaults.avatar) };
  if (configured === undefined &&
      state.avatar.url === '/models/lucas-transparent-idle-v2.gif' &&
      !state.background.url && state.background.color === '#d8dfd5') {
    return { ...state, background: { ...defaults.background } };
  }
  if (state.avatar.url === '/models/lucas-female-idle-v3.gif') {
    const mouth = state.avatar.mouth;
    const originalMouth = mouth?.x === 50.2 && mouth.y === 66 && mouth.width === 6 && mouth.height === 3;
    return { ...state, avatar: { ...state.avatar, url: '/models/lucas-female-idle-v5.gif',
      states: { ...LUCAS_FEMALE_STATES, ...Object.fromEntries(Object.entries(state.avatar.states ?? {}).map(([name, asset]) => [name,
        { ...asset, url: asset!.url.replace(/^(\/models\/lucas-female-(?:idle|looking|listening|thinking|happy|frowning|surprised))-v3\.gif$/, '$1-v5.gif') }])) },
      ...(originalMouth ? { mouth: { x: 44.4, y: 34.8, width: 7, height: 2.2 } } : {}),
    } };
  }
  if (state.avatar.url === '/models/lucas-male-idle-v3.gif') {
    const mouth = state.avatar.mouth;
    const originalMouth = mouth?.x === 51.5 && mouth.y === 67 && mouth.width === 6 && mouth.height === 3;
    return { ...state, avatar: { ...state.avatar, url: '/models/lucas-male-idle-v5.gif',
      states: { ...LUCAS_MALE_STATES, ...Object.fromEntries(Object.entries(state.avatar.states ?? {}).map(([name, asset]) => [name,
        { ...asset, url: asset!.url.replace(/^(\/models\/lucas-male-(?:idle|looking|listening|thinking|happy|frowning|surprised))-v3\.gif$/, '$1-v5.gif') }])) },
      ...(originalMouth ? { mouth: { x: 48.5, y: 38.1, width: 7, height: 2.2 } } : {}),
    } };
  }
  return state;
}

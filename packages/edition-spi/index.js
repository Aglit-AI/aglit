// Edition boundary between the AGPL core and the commercial `ee/` packages.
// Types and contract: index.d.ts. Core reads team features through this boundary;
// one optional loader per app names `ee/` (README.md).

export const FREE_MAX_PEOPLE = 1;
export const FREE_MAX_DEVICES = 5;
export const TEAM_TRIAL_DAYS = 30;
// Observe only: limit decisions are logged, never enforced, until a separately
// approved Production deploy changes this (ee-plan Phase 5).
export const LIMIT_ENFORCEMENT = 'observe';
export const TEAM_FEATURES_UNAVAILABLE = 'team_features_unavailable';

const DAY_MS = 24 * 60 * 60 * 1000;
const NO_FEATURES = Object.freeze(new Set());

export function teamTrialEndsAt(startedAt) {
  return new Date(Date.parse(startedAt) + TEAM_TRIAL_DAYS * DAY_MS).toISOString();
}

/** The free tier: one person on up to five computers, no team features. */
export const coreEditionPolicy = Object.freeze({
  edition: 'core',
  limits() {
    return { maxPeople: FREE_MAX_PEOPLE, maxDevices: FREE_MAX_DEVICES };
  },
  canAddPerson() {
    return { allowed: false, reason: TEAM_FEATURES_UNAVAILABLE };
  },
  canAddDevice(owner) {
    return owner.computers < FREE_MAX_DEVICES
      ? { allowed: true, reason: 'free_tier' }
      : { allowed: false, reason: 'device_limit_reached' };
  },
  memberAccess(_team, isOwner) {
    return isOwner ? 'full' : 'read_only';
  },
  features() {
    return NO_FEATURES;
  },
});

// One registry per JavaScript realm, shared even if a bundler includes this
// module twice (for example once through core and once through an ee/ entry).
const REGISTRY = Symbol.for('aglit.edition.registry.v1');

function registry() {
  const holder = globalThis;
  if (!holder[REGISTRY]) holder[REGISTRY] = { policy: undefined, extensions: {} };
  return holder[REGISTRY];
}

export function registerEdition(registration) {
  if (!registration || typeof registration !== 'object') throw new TypeError('registerEdition needs a registration');
  const state = registry();
  if (registration.policy) {
    if (state.policy && state.policy !== registration.policy) throw new Error('An edition policy is already registered');
    state.policy = registration.policy;
  }
  for (const [area, extension] of Object.entries(registration.extensions ?? {})) {
    if (state.extensions[area] && state.extensions[area] !== extension)
      throw new Error(`The ${area} edition extension is already registered`);
    state.extensions[area] = extension;
  }
}

export function edition() {
  const state = registry();
  const policy = state.policy ?? coreEditionPolicy;
  return { policy, edition: policy.edition, extensions: state.extensions };
}

export function editionExtension(area) {
  return registry().extensions[area];
}

export function hasEditionFeature(feature) {
  return edition().policy.features().has(feature);
}

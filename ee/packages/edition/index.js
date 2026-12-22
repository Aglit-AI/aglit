// Copyright (c) 2024-2026 Aglit AI, Inc. Licensed under the Aglit Enterprise License (ee/LICENSE).
//
// The team edition policy: seats, the 30-day team trial and self-host license
// seats. Core reads it only through @aglit-ai/edition-spi; ee/ entry points
// register it. Types: index.d.ts.

import {
  FREE_MAX_DEVICES,
  FREE_MAX_PEOPLE,
  registerEdition,
  teamTrialEndsAt,
} from '../../../packages/edition-spi/index.js';

/** The TeamAccessState member cap, which also bounds a team in a trial or grandfathered. */
export const MAX_TEAM_PEOPLE = 250;

/** Features this repository actually implements today. Others are refused at registration. */
export const IMPLEMENTED_FEATURES = Object.freeze(['teams', 'billing', 'pool']);
export const HOSTED_FEATURES = IMPLEMENTED_FEATURES;
/** Self-hosted installations without a license, or with a license that names no features. */
export const SELF_HOSTED_DEFAULT_FEATURES = Object.freeze(['teams']);

const validSeats = value => (Number.isSafeInteger(value) && value >= 0 ? value : undefined);

function trialState(team, now) {
  if (!team.trialStartedAt || !Number.isFinite(Date.parse(team.trialStartedAt))) return { started: false, active: false };
  const endsAt = teamTrialEndsAt(team.trialStartedAt);
  return { started: true, active: now < Date.parse(endsAt), endsAt };
}

/**
 * Build the team policy.
 * - `features`: the paid features this build offers.
 * - `seats(team)`: paid seats for a team. Defaults to the seats the caller read
 *   from server state (`team.seats`); self-hosted builds pass license seats.
 */
export function createTeamEditionPolicy({ features, seats } = {}) {
  const offered = Object.freeze(new Set(features ?? HOSTED_FEATURES));
  for (const feature of offered)
    if (!IMPLEMENTED_FEATURES.includes(feature)) throw new Error(`Unknown or unimplemented edition feature: ${feature}`);
  const paidSeats = team => validSeats(seats ? seats(team) : team.seats);
  const policy = {
    edition: 'ee',
    limits(team) {
      if (!team) return { maxPeople: FREE_MAX_PEOPLE, maxDevices: FREE_MAX_DEVICES };
      const purchased = paidSeats(team) ?? 0;
      const trial = trialState(team, Date.now());
      const open = team.grandfathered || !trial.started || trial.active;
      return {
        maxPeople: open ? MAX_TEAM_PEOPLE : Math.max(FREE_MAX_PEOPLE, purchased),
        maxDevices: FREE_MAX_DEVICES,
      };
    },
    canAddPerson(team, now) {
      const next = team.acceptedPeople + 1;
      if (next <= FREE_MAX_PEOPLE) return { allowed: true, reason: 'free_tier' };
      const purchased = paidSeats(team);
      if (purchased !== undefined && purchased >= next) return { allowed: true, reason: 'seats' };
      if (team.grandfathered) return { allowed: true, reason: 'grandfathered' };
      const trial = trialState(team, now);
      // The second accepted person starts the 30-day team trial.
      if (!trial.started)
        return { allowed: true, reason: 'team_trial', startsTrial: true, trialEndsAt: teamTrialEndsAt(new Date(now).toISOString()) };
      if (trial.active) return { allowed: true, reason: 'team_trial', trialEndsAt: trial.endsAt };
      return { allowed: false, reason: 'team_seats_required', trialEndsAt: trial.endsAt };
    },
    canAddDevice(owner) {
      if (owner.computers < FREE_MAX_DEVICES) return { allowed: true, reason: 'free_tier' };
      if (owner.teamEntitlement) return { allowed: true, reason: 'team_entitlement' };
      return { allowed: false, reason: 'device_limit_reached' };
    },
    memberAccess(team, isOwner, now) {
      if (isOwner || team.acceptedPeople <= FREE_MAX_PEOPLE || team.grandfathered) return 'full';
      const purchased = paidSeats(team);
      if (purchased !== undefined && purchased >= team.acceptedPeople) return 'full';
      const trial = trialState(team, now);
      // A team that has not started its trial yet is about to: its first
      // second-person acceptance starts it.
      return !trial.started || trial.active ? 'full' : 'read_only';
    },
    features() {
      return offered;
    },
  };
  return Object.freeze(policy);
}

/** Aglit's hosted service. Seats come from the team's subscription record, read by the caller. */
export const hostedEditionPolicy = createTeamEditionPolicy({ features: HOSTED_FEATURES });

/**
 * A self-hosted installation. `readLicense()` returns the verified license
 * claims (see packages/server/src/license-contract.cjs) or `null`. Without a
 * v2 license the installation still gets the free tier and the 30-day team
 * trial; after the trial, every person beyond the first needs a license seat.
 */
export function createSelfHostedEditionPolicy(readLicense) {
  if (typeof readLicense !== 'function') throw new TypeError('createSelfHostedEditionPolicy needs a license reader');
  const claims = () => {
    const license = readLicense();
    return license && license.version === 2 && license.edition === 'ee' ? license : null;
  };
  const licensed = createTeamEditionPolicy({
    features: IMPLEMENTED_FEATURES,
    seats: () => claims()?.seats,
  });
  // Features follow the license on every read, so a renewed or lapsed license
  // takes effect without a restart.
  return Object.freeze({
    ...licensed,
    features() {
      const named = claims()?.features;
      const list = Array.isArray(named) && named.length ? named : SELF_HOSTED_DEFAULT_FEATURES;
      return new Set(list.filter(feature => IMPLEMENTED_FEATURES.includes(feature)));
    },
  });
}

/** Register the hosted team edition. Call once, from an ee/ entry point, before core modules serve requests. */
export function registerHostedEdition(extensions) {
  registerEdition({ policy: hostedEditionPolicy, ...(extensions ? { extensions } : {}) });
}

/** Register the self-hosted team edition, reading license claims on each decision. */
export function registerSelfHostedEdition(readLicense, extensions) {
  registerEdition({ policy: createSelfHostedEditionPolicy(readLicense), ...(extensions ? { extensions } : {}) });
}

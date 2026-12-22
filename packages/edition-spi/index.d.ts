/**
 * Edition boundary between the AGPL core and the commercial `ee/` packages.
 *
 * The cloud API and the Desktop API read team features through this package.
 * Hosted Workers start from an `ee/` entry point and the Desktop API has one
 * optional loader, so `registerEdition()` runs before any core module reads
 * `edition()`. The shared UI and the phone app do not use this registry: their
 * loaders import `ee/` by file path when the folder exists at build time
 * (README.md). A build without `ee/` gets the defaults below: one person, up to
 * five computers.
 */

/** Paid features. Each one is present only when an `ee/` package registers it. */
export type EditionFeature = 'teams' | 'sso' | 'scim' | 'audit' | 'policies' | 'pool' | 'billing';

/** Whether limit decisions only log (`observe`) or also refuse (`enforce`). */
export type LimitEnforcement = 'observe' | 'enforce';

/** Inputs for a person-limit decision. Counts come from authoritative server state. */
export type TeamSummary = {
  teamId: string;
  /** Accepted people, counting the owner. */
  acceptedPeople: number;
  /** When the 30-day team trial started (ISO time), if it has. */
  trialStartedAt?: string;
  /** Paid seats on record (hosted subscription, store purchase or self-host license). */
  seats?: number;
  /** The team already had two or more accepted people before the limits cut-over. */
  grandfathered?: boolean;
};

/** Inputs for a device-limit decision. */
export type OwnerSummary = {
  ownerUserId: string;
  /** Registered computers that run the desktop runtime (Host-created VMs included; phones and simulators excluded). */
  computers: number;
  /** A paid or trial team entitlement covers this owner's computers. */
  teamEntitlement?: boolean;
};

export type EditionDecision = {
  allowed: boolean;
  /** Stable machine-readable reason, e.g. `free_tier`, `team_trial`, `seats`, `grandfathered`, `team_features_unavailable`, `device_limit_reached`, `team_seats_required`. */
  reason: string;
  /** The 30-day team trial starts with this action. */
  startsTrial?: boolean;
  /** When the trial ends (ISO time), if one applies. */
  trialEndsAt?: string;
};

export type EditionLimits = { maxPeople: number; maxDevices: number };

/** Seat and limit policy. Core default: one person, five computers, no team features. */
export interface EditionPolicy {
  readonly edition: 'core' | 'ee';
  limits(team?: TeamSummary): EditionLimits;
  /** May one more accepted person join this team? */
  canAddPerson(team: TeamSummary, now: number): EditionDecision;
  /** May this owner register one more computer? */
  canAddDevice(owner: OwnerSummary, now: number): EditionDecision;
  /** After the trial, people beyond the owner without a seat become read-only. */
  memberAccess(team: TeamSummary, isOwner: boolean, now: number): 'full' | 'read_only';
  features(): ReadonlySet<EditionFeature>;
}

export type EditionRegistration = {
  policy?: EditionPolicy;
  /** Area-specific extensions (`publicApi`, `desktop`), typed by the core package that reads them. The shared UI and phone app extensions are not registered here. */
  extensions?: Record<string, unknown>;
};

export type EditionState = {
  readonly policy: EditionPolicy;
  readonly edition: 'core' | 'ee';
  readonly extensions: Readonly<Record<string, unknown>>;
};

export declare const FREE_MAX_PEOPLE: 1;
export declare const FREE_MAX_DEVICES: 5;
export declare const TEAM_TRIAL_DAYS: 30;
/** Limits only log until a separately approved Production deploy turns enforcement on. */
export declare const LIMIT_ENFORCEMENT: LimitEnforcement;
/** Error code returned by core for actions that need a second person. */
export declare const TEAM_FEATURES_UNAVAILABLE: 'team_features_unavailable';

export declare const coreEditionPolicy: EditionPolicy;

/** Register the `ee/` edition. Call once per area from an `ee/` entry point, before core modules load. */
export declare function registerEdition(registration: EditionRegistration): void;
/** The current edition; core defaults when nothing is registered. */
export declare function edition(): EditionState;
/** One area's registered extension, or `undefined` in a core build. */
export declare function editionExtension<T>(area: string): T | undefined;
export declare function hasEditionFeature(feature: EditionFeature): boolean;
/** Trial end for a start time (ISO), using `TEAM_TRIAL_DAYS`. */
export declare function teamTrialEndsAt(startedAt: string): string;

// Copyright (c) 2024-2026 Aglit AI, Inc. Licensed under the Aglit Enterprise License (ee/LICENSE).
import type { EditionFeature, EditionPolicy, TeamSummary } from '../../../packages/edition-spi/index.js';

export declare const MAX_TEAM_PEOPLE: 250;
/** Features this repository implements today. */
export declare const IMPLEMENTED_FEATURES: readonly EditionFeature[];
export declare const HOSTED_FEATURES: readonly EditionFeature[];
export declare const SELF_HOSTED_DEFAULT_FEATURES: readonly EditionFeature[];

/** Verified self-host license claims, as returned by `verifyEnvelope` in packages/server. */
export type EditionLicenseClaims = {
  version: 1 | 2;
  expiresAt: number;
  edition?: 'ee';
  /** People the license pays for, the owner included. */
  seats?: number;
  features?: EditionFeature[];
};

export type TeamEditionPolicyOptions = {
  features?: readonly EditionFeature[];
  /** Paid seats for a team. Default: `team.seats`, read by the caller from server state. */
  seats?: (team: TeamSummary) => number | undefined;
};

export declare function createTeamEditionPolicy(options?: TeamEditionPolicyOptions): EditionPolicy;
export declare const hostedEditionPolicy: EditionPolicy;
export declare function createSelfHostedEditionPolicy(readLicense: () => EditionLicenseClaims | null): EditionPolicy;
export declare function registerHostedEdition(extensions?: Record<string, unknown>): void;
export declare function registerSelfHostedEdition(
  readLicense: () => EditionLicenseClaims | null,
  extensions?: Record<string, unknown>
): void;

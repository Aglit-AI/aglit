// Copyright (c) 2024-2026 Aglit AI, Inc. Licensed under the Aglit Enterprise License (ee/LICENSE).
// Registers the self-hosted team edition, before the core server Worker loads.
import { verifyEnvelope } from '../../../../packages/server/src/license-contract.cjs';
import { registerSelfHostedEdition, type EditionLicenseClaims } from '../../edition/index.js';
import { publicApiTeamExtension } from './extension';

export type LicenseEnv = { AGLIT_ENTERPRISE_LICENSE?: unknown; AGLIT_APP_ORIGIN?: unknown };

let licenseSource: unknown;
let license: EditionLicenseClaims | null = null;

/** Verify the license once per value; an invalid or missing license gives no seats. */
export function observeLicense(env: LicenseEnv) {
  if (env.AGLIT_ENTERPRISE_LICENSE === licenseSource) return;
  licenseSource = env.AGLIT_ENTERPRISE_LICENSE;
  try {
    license = licenseSource === undefined ? null : verifyEnvelope(JSON.parse(String(licenseSource)), env.AGLIT_APP_ORIGIN);
  } catch {
    license = null;
  }
}

// Expiry is checked on every decision, so a lapsed license stops granting seats
// without a restart (the runtime also stops at expiry today).
registerSelfHostedEdition(() => (license && license.expiresAt * 1000 > Date.now() ? license : null),
  { publicApi: publicApiTeamExtension });

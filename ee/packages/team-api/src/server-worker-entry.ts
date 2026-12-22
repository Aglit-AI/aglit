// Copyright (c) 2024-2026 Aglit AI, Inc. Licensed under the Aglit Enterprise License (ee/LICENSE).
//
// Self-hosted server Worker entry for `packages/server/scripts/build.cjs --edition ee`.
// It registers the self-hosted team edition, then serves the core server Worker
// unchanged. Seats and features come from a verified v2 license
// (AGLIT_ENTERPRISE_LICENSE, passed by the server runtime). Without one, the
// installation gets the free tier and the 30-day team trial.
import { observeLicense, type LicenseEnv } from './register-server-edition';
import coreServer, { TeamAccessState as CoreTeamAccessState } from '../../../../packages/server/src/worker';

export * from '../../../../packages/server/src/worker';

/**
 * The same Durable Object class under the same name, so bindings and
 * migrations do not change. Person-limit decisions run inside it, possibly in
 * an isolate that has not served a Worker request yet, so it reads the
 * license from its own environment.
 */
export class TeamAccessState extends CoreTeamAccessState {
  constructor(ctx: DurableObjectState, env: LicenseEnv) {
    super(ctx, env as never);
    observeLicense(env);
  }
}

export default {
  async fetch(request: Request, env: Record<string, unknown>, ctx: unknown) {
    observeLicense(env);
    return coreServer.fetch(request, env, ctx);
  },
};

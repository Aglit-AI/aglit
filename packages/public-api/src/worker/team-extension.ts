// The team-features extension point. Core never imports ee/: an ee/ entry point
// registers this extension under `publicApi` before it loads the core Worker.
// Without it, one person keeps every feature for their own computers and each
// action that needs a second person answers `team_features_unavailable`.
import type { DurableObjectStorage, DurableObjectTransaction } from '@cloudflare/workers-types';
import type { Context, Hono } from 'hono';
import type { RestrictedTeamRole, TeamRole } from '@aglit-ai/types';
import { editionExtension, TEAM_FEATURES_UNAVAILABLE } from '../../../edition-spi/index.js';
import type { AccountComputerTransfers } from './account-computer-transfers';
import type { TeamDirectoryActor, TeamOwnershipCommit } from './account-team-directory';
import type { ComputerIdentity, ComputerIdentityEnv } from './computer-identity';
import type { TeamPoolAccess } from './models-worker';
import type { TeamDefinition } from './team-access-catalog-shared';
import type { TeamAccessEnv, TeamOperation, TeamPolicy, TeamPolicyView } from './team-access-state';

export const TEAM_FEATURES_UNAVAILABLE_MESSAGE = 'Team features are not included in this build.';

export type RequestTeamAccess = {
  teams(): Promise<TeamDefinition[]>;
  role(deviceId: string): TeamRole | undefined;
  devices(deviceIds: string[]): Promise<Set<string>>;
};
export type SquadCreationScope = {
  companyId: string; teamId: string; deviceId: string; ownerUserId: string; ownerEmail: string;
};
/** Handlers by `METHOD /path`, as the core app mounts them. */
export type TeamRoutes = Readonly<Record<string, (c: Context<any>) => Response | Promise<Response>>>;
export type SharedEndpoint = { deviceId: string; ownerUserId: string };

/** One people-aware policy transaction. Each step runs at a fixed point of TeamAccessState.fetch. */
export type TeamPolicyChange = {
  /** Runs after the operation changed the in-memory policy and before anything is stored. */
  applied(): Promise<void>;
  /** Moves old reviewed invitation requests to their own records. True when the policy changed. */
  archive(): Promise<boolean>;
  response(result: unknown): { body: unknown; headers: Record<string, string> };
};

export interface PublicApiTeamExtension {
  people: {
    /** Actions whose policy change is written to the access audit. */
    audited: ReadonlySet<string>;
    apply(policy: TeamPolicy, team: TeamDefinition, operation: TeamOperation, now: number): unknown;
    /** Refuses changes to the people of a pending ownership transfer. */
    guard(transaction: DurableObjectTransaction, team: TeamDefinition, operation: TeamOperation): Promise<void>;
    /** Finishes request-only operations, or returns the operation to apply. */
    prepare(transaction: DurableObjectTransaction, policy: TeamPolicy, team: TeamDefinition, operation: TeamOperation):
      Promise<{ result: unknown } | { operation: TeamOperation }>;
    begin(transaction: DurableObjectTransaction, policy: TeamPolicy, team: TeamDefinition, operation: TeamOperation):
      Promise<TeamPolicyChange>;
    /** Runs in the calling Worker after the policy is committed. */
    committed(env: TeamAccessEnv, team: TeamDefinition, operation: TeamOperation, response: { headers: { get(name: string): string | null } }, body: unknown): Promise<unknown>;
  };
  directory: {
    invitationId(storage: DurableObjectStorage, teamId: string): string;
    commitOwnership(storage: DurableObjectStorage, transfers: AccountComputerTransfers, input: TeamOwnershipCommit): TeamDefinition[];
  };
  routes: {
    /** `/api/team/*`: ownership, sign-ins, squads and membership. */
    management: TeamRoutes;
    /** `/api/companies/teams/*`: invitations, acceptance and invite links. */
    teamAccess: TeamRoutes;
    /** `/api/companies/*`: company roles, join requests and proposals. */
    companies: TeamRoutes;
    /** The signed-out page behind an invitation link. */
    invitationPage(c: Context<any>): Promise<Response>;
    /** `POST /api/team/access` actions that add, change or remove a person. */
    changePerson(c: Context<any>, body: Record<string, unknown>, actor: TeamDirectoryActor): Promise<Response>;
  };
  management: {
    details(env: ComputerIdentityEnv, team: TeamDefinition, actor: TeamDirectoryActor, policy: TeamPolicyView): Promise<object>;
    /** Whether an accepted member of this team enrolled the computer. */
    enrolledByMember(policy: TeamPolicyView, ownerEmail: string | undefined): boolean;
  };
  relay: {
    requestTeamAccess(env: TeamAccessEnv & ComputerIdentityEnv, email: string): RequestTeamAccess;
    allowsRestrictedRoute(role: RestrictedTeamRole, method: string, pathname: string): boolean;
    /** The team two people's computers share, if any. */
    teammateDeviceTeam(env: TeamAccessEnv, source: SharedEndpoint, target: SharedEndpoint, refused?: (reason: string) => void): Promise<string | undefined>;
  };
  squads: {
    creationScope(c: Context<any>, env: TeamAccessEnv & ComputerIdentityEnv, teamId?: string): Promise<SquadCreationScope | undefined>;
    creationProofPayload(scope: SquadCreationScope & { sessionId: string }): Uint8Array<ArrayBuffer>;
    rosterRequest(request: Request, env: ComputerIdentityEnv & { AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY?: string }): Promise<Response>;
    permitsDelivery(c: Context<any>, source: ComputerIdentity | null, sessionId: unknown, emails: readonly string[]): Promise<boolean>;
  };
  notifications: {
    acceptedMember(env: ComputerIdentityEnv, source: { deviceId: string; employeeId?: string }, email: string): Promise<boolean>;
  };
  models: {
    /** An Aglit Account Pool grant served to this computer's team by another account. */
    teamPool(c: Context<any>): Promise<TeamPoolAccess | Response | undefined>;
    dispatch(c: Context<any>, team: TeamPoolAccess & { poolDeviceId: string }, body: ArrayBuffer | null,
      operation?: 'responses' | 'catalog'): Promise<Response>;
  };
}

export const teamExtension = () => editionExtension<PublicApiTeamExtension>('publicApi');

export const teamFeaturesUnavailable = () => Response.json(
  { error: TEAM_FEATURES_UNAVAILABLE_MESSAGE, code: TEAM_FEATURES_UNAVAILABLE },
  { status: 403, headers: { 'Cache-Control': 'private, no-store' } });

/**
 * Mounts the people routes of one app. The route list is core, so a build without
 * ee/ serves the same API and answers each one: with `alone` where one person simply
 * has nothing to list, otherwise that team features are not included.
 */
export function mountTeamRoutes(app: Hono<any>, area: 'management' | 'teamAccess' | 'companies',
  routes: Readonly<Record<string, null | object>>) {
  for (const [key, alone] of Object.entries(routes)) {
    const [method, path] = key.split(' ');
    app.on(method, path, c => {
      const extension = teamExtension();
      if (!extension) return alone ? Response.json(alone, { headers: { 'Cache-Control': 'private, no-store' } }) : teamFeaturesUnavailable();
      const handler = extension.routes[area][key];
      if (!handler) throw new Error('Missing team route handler: ' + key);
      return handler(c);
    });
  }
}

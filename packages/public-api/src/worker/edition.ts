// The Worker's view of the edition boundary. Core reads paid team features only
// through @aglit-ai/edition-spi; an ee/ entry point registers them first.
import {
  edition,
  LIMIT_ENFORCEMENT,
  TEAM_FEATURES_UNAVAILABLE,
  type EditionDecision,
  type OwnerSummary,
  type TeamSummary,
} from '../../../edition-spi/index.js';

export { TEAM_FEATURES_UNAVAILABLE };

export type LimitCheck = { decision: EditionDecision; refuse: boolean };

/**
 * Persisted per-team edition facts, kept under their own TeamAccessState key so
 * the team policy and its views do not change shape. Written only by an ee/ build.
 */
export type TeamEditionRecord = {
  version: 1;
  /** When this team was first evaluated by the team edition (the limits cut-over for this team). */
  firstEvaluatedAt: string;
  /** Accepted people at that first evaluation; two or more means the team predates the limits. */
  acceptedPeopleAtFirstEvaluation: number;
  /** When the second accepted person started the 30-day team trial. */
  trialStartedAt?: string;
  trialReason?: 'second_person';
};
export const TEAM_EDITION_RECORD_KEY = 'team-edition:v1';

export function teamSummary(teamId: string, acceptedPeople: number, record: TeamEditionRecord | undefined): TeamSummary {
  return {
    teamId,
    acceptedPeople,
    ...(record?.trialStartedAt ? { trialStartedAt: record.trialStartedAt } : {}),
    ...(record && record.acceptedPeopleAtFirstEvaluation >= 2 ? { grandfathered: true } : {}),
  };
}

function limitCheck(event: string, decision: EditionDecision, ids: Record<string, string | number>): LimitCheck {
  if (decision.allowed) return { decision, refuse: false };
  const refuse = LIMIT_ENFORCEMENT === 'enforce';
  console.warn(refuse ? event.replace('_would_block', '_blocked') : event, {
    reason: decision.reason, edition: edition().edition, ...ids,
  });
  return { decision, refuse };
}

/** May one more accepted person join? Logs `person_limit_would_block` while limits only observe. */
export function checkPersonLimit(team: TeamSummary, action: string, now = Date.now()): LimitCheck {
  return limitCheck('person_limit_would_block', edition().policy.canAddPerson(team, now),
    { teamId: team.teamId, acceptedPeople: team.acceptedPeople, action });
}

/** May this owner register one more computer? Logs `device_limit_would_block` while limits only observe. */
export function checkDeviceLimit(owner: OwnerSummary, deviceId: string, now = Date.now()): LimitCheck {
  return limitCheck('device_limit_would_block', edition().policy.canAddDevice(owner, now),
    { ownerUserId: owner.ownerUserId, computers: owner.computers, deviceId });
}

export const isTeamEdition = () => edition().edition === 'ee';

// Copyright (c) 2024-2026 Aglit AI, Inc. Licensed under the Aglit Enterprise License (ee/LICENSE).
// Person limit: the free tier, the 30-day team trial and seats, evaluated when a person joins.
import { edition, type TeamSummary } from '../../../../../packages/edition-spi/index.js';
import { limitCheck, type LimitCheck } from '../../../../../packages/public-api/src/worker/edition';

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

/** May one more accepted person join? Logs `person_limit_would_block` while limits only observe. */
export function checkPersonLimit(team: TeamSummary, action: string, now = Date.now()): LimitCheck {
  return limitCheck('person_limit_would_block', edition().policy.canAddPerson(team, now),
    { teamId: team.teamId, acceptedPeople: team.acceptedPeople, action });
}

export const isTeamEdition = () => edition().edition === 'ee';

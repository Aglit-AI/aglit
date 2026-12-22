// The Worker's view of the edition boundary. Core reads paid team features only
// through @aglit-ai/edition-spi; an ee/ entry point registers them first.
import {
  edition,
  LIMIT_ENFORCEMENT,
  TEAM_FEATURES_UNAVAILABLE,
  type EditionDecision,
  type OwnerSummary,
} from '../../../edition-spi/index.js';

export { TEAM_FEATURES_UNAVAILABLE };

export type LimitCheck = { decision: EditionDecision; refuse: boolean };

export function limitCheck(event: string, decision: EditionDecision, ids: Record<string, string | number>): LimitCheck {
  if (decision.allowed) return { decision, refuse: false };
  const refuse = LIMIT_ENFORCEMENT === 'enforce';
  console.warn(refuse ? event.replace('_would_block', '_blocked') : event, {
    reason: decision.reason, edition: edition().edition, ...ids,
  });
  return { decision, refuse };
}

/** May this owner register one more computer? Logs `device_limit_would_block` while limits only observe. */
export function checkDeviceLimit(owner: OwnerSummary, deviceId: string, now = Date.now()): LimitCheck {
  return limitCheck('device_limit_would_block', edition().policy.canAddDevice(owner, now),
    { ownerUserId: owner.ownerUserId, computers: owner.computers, deviceId });
}

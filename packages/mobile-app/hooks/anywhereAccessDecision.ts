export type AnywhereAccessChallengePayload = {
  requiresTwoFactor?: boolean;
  challenge?: unknown;
  sessionId?: string | null;
};

export type AnywhereAccessConnectDecisionInput = {
  payload: AnywhereAccessChallengePayload | null | undefined;
  hasLinkedTargetSession: boolean;
  hasReusableActiveSession: boolean;
  hasLocalKeys: boolean;
  forceNewChallenge: boolean;
};

export type AnywhereAccessConnectDecision =
  | 'reuse-linked-session'
  | 'reuse-active-session'
  | 'request-reset-challenge'
  | 'keep-dialog-closed'
  | 'show-verification-error';

export const decideConnectFlowWithoutSessionPayload = (
  input: AnywhereAccessConnectDecisionInput
): AnywhereAccessConnectDecision => {
  const {
    payload,
    hasLinkedTargetSession,
    hasReusableActiveSession,
    hasLocalKeys,
    forceNewChallenge,
  } = input;

  if (payload?.requiresTwoFactor === true && payload?.challenge) {
    return 'request-reset-challenge';
  }

  if (forceNewChallenge) {
    return 'request-reset-challenge';
  }

  if (hasLinkedTargetSession) {
    return 'reuse-linked-session';
  }

  if (hasReusableActiveSession && hasLocalKeys) {
    return 'reuse-active-session';
  }

  if (payload?.requiresTwoFactor === false && !payload?.challenge) {
    return 'keep-dialog-closed';
  }

  return 'show-verification-error';
};

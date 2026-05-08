export const decideConnectFlowWithoutSessionPayload = input => {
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

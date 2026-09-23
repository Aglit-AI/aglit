/** Presentation metadata only; never an authentication or routing credential. */
export const COMPLETION_REVIEWER_AUTHOR = {
  kind: 'agent' as const,
  id: 'completion-proof-verifier',
  displayName: 'Completion check',
  role: 'reviewer' as const,
};

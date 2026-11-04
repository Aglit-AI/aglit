/** Keep the displayed code bound to its original request while other remote
 * clients arrive. A summary update must not silently swap approval targets. */
export function selectRemoteSecurityChallenge<T extends { challengeId: string }>(pending: readonly T[], current: T | undefined, hidden: ReadonlySet<string>): T | undefined {
  return pending.find(value => value.challengeId === current?.challengeId && !hidden.has(value.challengeId)) ??
    pending.find(value => !hidden.has(value.challengeId));
}

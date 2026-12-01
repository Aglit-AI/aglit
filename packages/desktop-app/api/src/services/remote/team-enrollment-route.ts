/** The relay, the signed envelope and the receiving computer all match this route with a
 * literal team id (`[A-Za-z0-9._:-]{1,128}`). Percent-encoding (`personal:` becomes
 * `personal%3A`) made every broadcast miss the route, so the id is validated, not encoded. */
export function teamEnrollmentBroadcastPath(teamId: string): string {
  if (!/^[A-Za-z0-9._:-]{1,128}$/.test(teamId)) throw Error('Invalid team id for enrollment broadcast');
  return `/remote-access/api/teams/${teamId}/enrollment-broadcast`;
}

/** Same literal-id rule as the broadcast route. */
export function teamRemovedMembersPath(teamId: string): string {
  if (!/^[A-Za-z0-9._:-]{1,128}$/.test(teamId)) throw Error('Invalid team id for removed members');
  return `/remote-access/api/teams/${teamId}/removed-members`;
}

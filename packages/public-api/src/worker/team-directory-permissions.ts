/** Server-owned permission. Call only with an identity from consolidated human authentication.
 * This grants directory inspection, never team membership, writes, device access or mailbox access.
 */
export function hasTeamDirectoryMonitoringPermission(authenticatedEmail: string): boolean {
  return authenticatedEmail.trim().toLowerCase() === 'allen@aglit.ai';
}

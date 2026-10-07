/** Agent-to-agent approval policy. Authentication, task access and self-approval checks
 * remain authoritative in either mode. Set to 0 to restore manager-only file approvals.
 * Unknown values fail closed.
 */
export const areAgentPeerApprovalsEnabled = (
  env: Record<string, string | undefined> = process.env
): boolean =>
  env.AGLIT_AGENT_PEER_APPROVALS_ENABLED === undefined ||
  env.AGLIT_AGENT_PEER_APPROVALS_ENABLED === '1';

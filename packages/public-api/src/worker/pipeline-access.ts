/** Server-owned operator allowlist; claimed roles and request emails do not grant access. */
export const pipelineOperatorEmails = ['allen@aglit.ai', 'allen@aglit.ai'] as const;
export function isPipelineOperator(email: unknown): email is string {
  return typeof email === 'string' && pipelineOperatorEmails.some(allowed => allowed === email.trim().toLowerCase());
}

/** Server-owned operator allowlist; claimed roles and request emails do not grant access. */
import operatorEmails from '../../../pipeline-app/data/release-operators.json';
export const pipelineOperatorEmails: readonly string[] = operatorEmails;
export function isPipelineOperator(email: unknown): email is string {
  return typeof email === 'string' && pipelineOperatorEmails.some(allowed => allowed === email.trim().toLowerCase());
}

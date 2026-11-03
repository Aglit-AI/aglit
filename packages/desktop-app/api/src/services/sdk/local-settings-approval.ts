import type { Request } from 'express';
import { anywhereAccessChange } from '../../../../../host-setup-shared/src/native/anywhere-access-approval';

type Approval = { change: string; expiresAt: number };
// API and native main can be bundled separately within the original process.
const registry = globalThis as typeof globalThis & { __aglitLocalSettingsApprovalsV1?: WeakMap<object, Approval> };
const approvals = registry.__aglitLocalSettingsApprovalsV1 ??= new WeakMap<object, Approval>();
/** Code-owned receipt, never a request field, header flag, role, or UI assertion. */
export function bindLocalSettingsApproval(request: object, body: unknown, expiresAt = Date.now() + 60000) {
  approvals.set(request, { change: anywhereAccessChange(body), expiresAt });
}
export function consumeLocalSettingsApproval(request: Request): boolean {
  const approval = approvals.get(request);
  approvals.delete(request);
  return !!approval && approval.expiresAt >= Date.now() && approval.change === anywhereAccessChange(request.body);
}

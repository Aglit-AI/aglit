/** Native lifecycle transport only. Selectors never establish host or guest authority. */
export type CustomerHostVmControlState = Readonly<{
  state: 'running' | 'stopped' | 'starting' | 'unavailable';
  canStart: boolean; canStop: boolean; canRestart: boolean;
}>;
export type CustomerHostVmControlOwner = Readonly<{
  installationId: string; hostBinding: string; vmId: string; enrollmentRevision: string;
}>;
export type CustomerHostVmControlRequest = Readonly<{
  request_id: string; operation: 'stop' | 'restart'; expires_at: number;
}>;
export type CustomerHostVmControlExchangeInput =
  | Readonly<{ version: 1; action: 'poll'; owner: CustomerHostVmControlOwner; lease_id: string; state: CustomerHostVmControlState }>
  | Readonly<{ version: 1; action: 'ack'; owner: CustomerHostVmControlOwner; lease_id: string; request_id: string; outcome: 'accepted' | 'failed' }>;
export type CustomerHostVmControlExchangeResult =
  | Readonly<{ version: 1; action: 'poll'; lease_id: string; request: CustomerHostVmControlRequest | null }>
  | Readonly<{ version: 1; action: 'ack'; lease_id: string; request_id: string; outcome: 'accepted' | 'failed' }>;

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const fail = (): never => { throw Error('Closed original host VM control contract required'); };
function closed(value: unknown, keys: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).sort().join(',') !== keys) return fail();
  return value as Record<string, unknown>;
}
function id(value: unknown): string { if (typeof value !== 'string' || !uuid.test(value)) return fail(); return value; }
function outcome(value: unknown): 'accepted' | 'failed' { if (value !== 'accepted' && value !== 'failed') return fail(); return value; }
export function parseCustomerHostVmControlState(input: unknown): CustomerHostVmControlState {
  const value = closed(input, 'canRestart,canStart,canStop,state');
  if (!['running', 'stopped', 'starting', 'unavailable'].includes(value.state as string) ||
      ['canStart', 'canStop', 'canRestart'].some(key => typeof value[key] !== 'boolean')) return fail();
  return Object.freeze({ state: value.state as CustomerHostVmControlState['state'],
    canStart: value.canStart as boolean, canStop: value.canStop as boolean, canRestart: value.canRestart as boolean });
}
export function parseCustomerHostVmControlOwner(input: unknown): CustomerHostVmControlOwner {
  const value = closed(input, 'enrollmentRevision,hostBinding,installationId,vmId');
  if (typeof value.hostBinding !== 'string' || !/^customer-(?:mac|windows):[a-f0-9]{64}$/.test(value.hostBinding) ||
      typeof value.vmId !== 'string' || !value.vmId.startsWith('aglit-')) return fail();
  id(value.vmId.slice(6));
  return Object.freeze({ installationId: id(value.installationId), hostBinding: value.hostBinding,
    vmId: value.vmId, enrollmentRevision: id(value.enrollmentRevision) });
}
export function parseCustomerHostVmControlExchangeInput(input: unknown): CustomerHostVmControlExchangeInput {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return fail();
  const action = (input as Record<string, unknown>).action;
  const value = closed(input, action === 'poll' ? 'action,lease_id,owner,state,version' : 'action,lease_id,outcome,owner,request_id,version');
  if (value.version !== 1) return fail();
  const owner = parseCustomerHostVmControlOwner(value.owner), lease_id = id(value.lease_id);
  if (action === 'poll') return Object.freeze({ version: 1, action, owner, lease_id, state: parseCustomerHostVmControlState(value.state) });
  if (action !== 'ack') return fail();
  return Object.freeze({ version: 1, action, owner, lease_id, request_id: id(value.request_id), outcome: outcome(value.outcome) });
}
export function parseCustomerHostVmControlExchangeResult(input: unknown): CustomerHostVmControlExchangeResult {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return fail();
  const action = (input as Record<string, unknown>).action;
  const value = closed(input, action === 'poll' ? 'action,lease_id,request,version' : 'action,lease_id,outcome,request_id,version');
  if (value.version !== 1) return fail();
  const lease_id = id(value.lease_id);
  if (action === 'ack') return Object.freeze({ version: 1, action, lease_id, request_id: id(value.request_id), outcome: outcome(value.outcome) });
  if (action !== 'poll') return fail();
  if (value.request === null) return Object.freeze({ version: 1, action, lease_id, request: null });
  const request = closed(value.request, 'expires_at,operation,request_id');
  if (!['stop', 'restart'].includes(request.operation as string) || !Number.isSafeInteger(request.expires_at) || Number(request.expires_at) < 1) return fail();
  return Object.freeze({ version: 1, action, lease_id, request: Object.freeze({ request_id: id(request.request_id),
    operation: request.operation as 'stop' | 'restart', expires_at: request.expires_at as number }) });
}

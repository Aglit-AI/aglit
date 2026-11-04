/** Native lifecycle transport only. Selectors never establish host or guest authority. */
export type CustomerHostPhysicalCapacity = Readonly<{
  kind: 'aglit-enrolled-host-capacity-v1'; observedAt: number; freeBytes: number; diskIdentity: string;
}>;
export type CustomerHostVmControlState = Readonly<{
  state: 'running' | 'stopped' | 'starting' | 'unavailable';
  canStart: boolean; canStop: boolean; canRestart: boolean;
  disk?: Readonly<{ diskGB: number; canResize: boolean; pendingDiskGB?: number; resizeUnavailableReason?: 'native-adapter-required' }>;
}>;
export type CustomerHostVmControlOwner = Readonly<{
  installationId: string; hostBinding: string; vmId: string; enrollmentRevision: string;
}>;
export type CustomerHostVmControlRequest = Readonly<{
  request_id: string; expires_at: number;
}> & (Readonly<{ operation: 'stop' | 'restart' }> | Readonly<{ operation: 'resize'; disk_gb: number }>) ;

export type CustomerHostVmControlExchangeInput =
  | Readonly<{ version: 1; action: 'poll'; owner: CustomerHostVmControlOwner; lease_id: string; state: CustomerHostVmControlState; physicalCapacity?: CustomerHostPhysicalCapacity | null }>
  | Readonly<{ version: 1; action: 'read-capacity'; nonce: string }>
  | Readonly<{ version: 1; action: 'ack'; owner: CustomerHostVmControlOwner; lease_id: string; request_id: string; outcome: 'accepted' | 'failed' }>;
export type CustomerHostVmControlExchangeResult =
  | Readonly<{ version: 1; action: 'read-capacity'; nonce: string; owner: CustomerHostVmControlOwner; lease_id: string; capacity: CustomerHostPhysicalCapacity }>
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
export function parseCustomerHostPhysicalCapacity(input: unknown): CustomerHostPhysicalCapacity {
  const value=closed(input,'diskIdentity,freeBytes,kind,observedAt');
  if(value.kind!=='aglit-enrolled-host-capacity-v1'||!Number.isSafeInteger(value.observedAt)||Number(value.observedAt)<=0||
    !Number.isSafeInteger(value.freeBytes)||Number(value.freeBytes)<0||typeof value.diskIdentity!=='string'||!/^[a-f0-9]{64}$/.test(value.diskIdentity))return fail();
  return Object.freeze(value) as unknown as CustomerHostPhysicalCapacity;
}
export function parseCustomerHostVmControlState(input: unknown): CustomerHostVmControlState {
  const hasDisk = !!input && typeof input === 'object' && Object.prototype.hasOwnProperty.call(input, 'disk');
  const value = closed(input, hasDisk ? 'canRestart,canStart,canStop,disk,state' : 'canRestart,canStart,canStop,state');
  let disk: CustomerHostVmControlState['disk'];
  if (hasDisk) {
    const raw = value.disk as Record<string, unknown>;
    const keys=['canResize','diskGB'];for(const key of ['pendingDiskGB','resizeUnavailableReason'])if(raw&&Object.prototype.hasOwnProperty.call(raw,key))keys.push(key);
    const d=closed(raw,keys.sort().join(','));
    if(d.resizeUnavailableReason!==undefined&&(d.resizeUnavailableReason!=='native-adapter-required'||d.canResize!==false))return fail();
    if (!Number.isInteger(d.diskGB) || Number(d.diskGB) < 1 || Number(d.diskGB) > 1024 || typeof d.canResize !== 'boolean') return fail();
    if (Object.prototype.hasOwnProperty.call(d, 'pendingDiskGB')) parseCustomerVmDiskResize({disk_gb:d.pendingDiskGB});
    disk = Object.freeze({ diskGB: d.diskGB as number, canResize: d.canResize, ...(d.resizeUnavailableReason?{resizeUnavailableReason:'native-adapter-required' as const}:{}), ...(Object.prototype.hasOwnProperty.call(d,'pendingDiskGB') ? {pendingDiskGB:d.pendingDiskGB as number} : {}) });
  }
  if (!['running', 'stopped', 'starting', 'unavailable'].includes(value.state as string) ||
      ['canStart', 'canStop', 'canRestart'].some(key => typeof value[key] !== 'boolean')) return fail();
  return Object.freeze({ state: value.state as CustomerHostVmControlState['state'],
    canStart: value.canStart as boolean, canStop: value.canStop as boolean, canRestart: value.canRestart as boolean, ...(disk ? {disk} : {}) });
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
  if(action==='read-capacity'){
    const value=closed(input,'action,nonce,version');if(value.version!==1)return fail();
    return Object.freeze({version:1,action,nonce:id(value.nonce)});
  }
  const hasCapacity=action==='poll'&&Object.prototype.hasOwnProperty.call(input,'physicalCapacity');
  const value = closed(input, action === 'poll' ? hasCapacity?'action,lease_id,owner,physicalCapacity,state,version':'action,lease_id,owner,state,version' : 'action,lease_id,outcome,owner,request_id,version');
  if (value.version !== 1) return fail();
  const owner = parseCustomerHostVmControlOwner(value.owner), lease_id = id(value.lease_id);
  if (action === 'poll') return Object.freeze({ version: 1, action, owner, lease_id, state: parseCustomerHostVmControlState(value.state),
    ...(hasCapacity?{physicalCapacity:value.physicalCapacity===null?null:parseCustomerHostPhysicalCapacity(value.physicalCapacity)}:{}) });
  if (action !== 'ack') return fail();
  return Object.freeze({ version: 1, action, owner, lease_id, request_id: id(value.request_id), outcome: outcome(value.outcome) });
}
export function parseCustomerHostVmControlExchangeResult(input: unknown): CustomerHostVmControlExchangeResult {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return fail();
  const action = (input as Record<string, unknown>).action;
  if(action==='read-capacity'){
    const value=closed(input,'action,capacity,lease_id,nonce,owner,version');if(value.version!==1)return fail();
    return Object.freeze({version:1,action,nonce:id(value.nonce),owner:parseCustomerHostVmControlOwner(value.owner),lease_id:id(value.lease_id),capacity:parseCustomerHostPhysicalCapacity(value.capacity)});
  }
  const value = closed(input, action === 'poll' ? 'action,lease_id,request,version' : 'action,lease_id,outcome,request_id,version');
  if (value.version !== 1) return fail();
  const lease_id = id(value.lease_id);
  if (action === 'ack') return Object.freeze({ version: 1, action, lease_id, request_id: id(value.request_id), outcome: outcome(value.outcome) });
  if (action !== 'poll') return fail();
  if (value.request === null) return Object.freeze({ version: 1, action, lease_id, request: null });
  return Object.freeze({ version: 1, action, lease_id, request: parseCustomerHostVmControlRequest(value.request) });
}
export function parseCustomerVmDiskResize(input: unknown): Readonly<{disk_gb:number}> {
  const value=closed(input,'disk_gb');
  if(!Number.isInteger(value.disk_gb)||Number(value.disk_gb)<64||Number(value.disk_gb)>1024)return fail();
  return Object.freeze({disk_gb:value.disk_gb as number});
}
export function parseCustomerHostVmControlRequest(input: unknown): CustomerHostVmControlRequest {
  const resize=!!input&&typeof input==='object'&&(input as Record<string,unknown>).operation==='resize';
  const request=closed(input,resize?'disk_gb,expires_at,operation,request_id':'expires_at,operation,request_id');
  if(!['stop','restart','resize'].includes(request.operation as string)||!Number.isSafeInteger(request.expires_at)||Number(request.expires_at)<1)return fail();
  return Object.freeze({request_id:id(request.request_id),expires_at:request.expires_at as number,...(resize?{operation:'resize' as const,...parseCustomerVmDiskResize({disk_gb:request.disk_gb})}:{operation:request.operation as 'stop'|'restart'})});
}

/** Existing signed preloads already forward this closed resource-write variant.
 * An older controller rejects it before side effects. */
export type CustomerVmDiskResizeResourceWrite=Readonly<{operation:'resize_disk';disk_gb:number}>;
export function parseCustomerVmDiskResizeResourceWrite(input:unknown) {
 const value=closed(input,'disk_gb,operation');if(value.operation!=='resize_disk')return fail();return parseCustomerVmDiskResize({disk_gb:value.disk_gb});
}

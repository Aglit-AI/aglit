import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { CustomerHostVmControlExchangeInput, CustomerHostVmControlExchangeResult,
  CustomerHostVmControlOwner, CustomerHostVmControlState, CustomerHostPhysicalCapacity } from '../../../../../host-setup-shared/src/contracts/customer-host-vm-control';
import type { FileStorageManager } from '../core/file-storage-manager';
import type { ToolExecutionContext } from '../tool/tool-provider-types';
import { readCustomerGuestLocalOwner, matchesCustomerGuestLocalConfigurationReceipt } from './customer-guest-local-owner';
import { authorizeCustomerGuestSession } from './customer-guest-session-authority';
import { LocalHostTargetError } from '../../standalone/local-host-shell-target';

const heartbeatMs = 12000, intentMs = 30000, retentionMs = 24 * 60 * 60 * 1000, maximumRecords = 256;
const unavailable: CustomerHostVmControlState = Object.freeze({ state: 'unavailable', canStart: false, canStop: false, canRestart: false });
type Status = 'queued' | 'accepted' | 'failed' | 'expired';
type Intent = { request_id: string; operation: 'stop' | 'restart' | 'resize'; disk_gb?:number; status: Status; expires_at: number;
  actor: string; session: string; execution: string; lease: string; delivered: boolean; created: number };
type Lease = { id: string; seen: number; state: CustomerHostVmControlState; physicalCapacity?:CustomerHostPhysicalCapacity };
type Mailbox = { scope: string; lease?: Lease; records: Map<string, Intent> };
const mailboxes = new WeakMap<FileStorageManager, Mailbox>();
const denied = () => new LocalHostTargetError(403, 'original_local_host_vm_scope_required');
const conflict = () => new LocalHostTargetError(409, 'original_host_vm_lease_or_intent_conflict');
const key = (owner: CustomerHostVmControlOwner) => JSON.stringify([owner.installationId, owner.hostBinding, owner.vmId, owner.enrollmentRevision]);

async function readScope(storage: FileStorageManager) {
  const owner = readCustomerGuestLocalOwner();
  if (!owner) { mailboxes.delete(storage); throw denied(); }
  const root = process.platform === 'win32'
    ? path.win32.join(process.env.LOCALAPPDATA ?? '', 'Aglit Customer Guest', 'profile')
    : path.join(os.homedir(), 'Library/Application Support/Aglit Customer Guest/profile');
  const realRoot = fs.realpathSync(storage.userDataPath);
  if (process.platform === 'win32' ? realRoot.toLowerCase() !== root.toLowerCase() : realRoot !== root) {
    mailboxes.delete(storage); throw denied();
  }
  const receipt = await storage.get('customer-local-guest-configuration-v1', 'agent');
  if (!matchesCustomerGuestLocalConfigurationReceipt(receipt, owner) || JSON.stringify(readCustomerGuestLocalOwner()) !== JSON.stringify(owner)) {
    mailboxes.delete(storage); throw denied();
  }
  const snapshot = JSON.stringify([owner, receipt]);
  let mailbox = mailboxes.get(storage);
  if (!mailbox || mailbox.scope !== snapshot) {
    mailbox = { scope: snapshot, records: new Map() }; mailboxes.set(storage, mailbox);
  }
  const now = Date.now();
  for (const [id, intent] of mailbox.records) {
    if (intent.status === 'queued' && intent.expires_at <= now) intent.status = 'expired';
    if (intent.created + retentionMs < now) mailbox.records.delete(id);
  }
  return { owner, receipt, mailbox, snapshot };
}

async function scope(storage: FileStorageManager) {
  try { return await readScope(storage); }
  catch { mailboxes.delete(storage); throw denied(); }
}

async function assertIntentSession(deps: Parameters<typeof authorizeCustomerGuestSession>[0],
  original: Awaited<ReturnType<typeof scope>>, intent: Intent) {
  try {
    if (intent.actor !== original.receipt.employeeId) throw denied();
    await authorizeCustomerGuestSession(deps, intent.session);
    const current = await scope(deps.storage);
    if (current.mailbox !== original.mailbox || current.snapshot !== original.snapshot) throw denied();
  } catch { if (intent.status === 'queued') intent.status = 'failed'; throw denied(); }
}

/** Existing loopback SDK authentication precedes this private native-owner exchange.
 * A poll consumes delivery before its HTTP reply; a lost reply is never replayed. */
export async function exchangeCustomerHostVmControl(deps: Parameters<typeof authorizeCustomerGuestSession>[0],
  input: CustomerHostVmControlExchangeInput): Promise<CustomerHostVmControlExchangeResult> {
  const current = await scope(deps.storage), { mailbox } = current;
  const now = Date.now();
  if(input.action==='read-capacity'){
    const lease=mailbox.lease,capacity=lease?.physicalCapacity;
    if(!lease||lease.seen+heartbeatMs<=now||!capacity||now-capacity.observedAt>5000||capacity.observedAt-now>2000)
      throw new LocalHostTargetError(503,'original_host_capacity_unavailable');
    const {installationId,hostBinding,vmId,enrollmentRevision}=current.owner;
    return {version:1,action:'read-capacity',nonce:input.nonce,owner:{installationId,hostBinding,vmId,enrollmentRevision},lease_id:lease.id,capacity};
  }
  if (key(current.owner) !== key(input.owner)) throw denied();
  if (input.action === 'poll') {
    if (mailbox.lease && mailbox.lease.id !== input.lease_id) {
      if (mailbox.lease.seen + heartbeatMs > now) throw conflict();
      for (const intent of mailbox.records.values()) if (intent.status === 'queued') intent.status = 'expired';
    }
    const capacity=input.physicalCapacity;
    if(capacity&&(now-capacity.observedAt>5000||capacity.observedAt-now>2000))
      throw new LocalHostTargetError(503,'original_host_capacity_unavailable');
    mailbox.lease = { id: input.lease_id, seen: now, state: input.state, ...(capacity?{physicalCapacity:capacity}:{}) };
    const pending = [...mailbox.records.values()].find(intent => intent.status === 'queued' && !intent.delivered && intent.lease === input.lease_id);
    if (!pending) return { version: 1, action: 'poll', lease_id: input.lease_id, request: null };
    if (pending.operation === 'resize' ? !input.state.disk?.canResize : pending.operation === 'stop' ? !input.state.canStop : !input.state.canRestart) {
      pending.status = 'failed';
      return { version: 1, action: 'poll', lease_id: input.lease_id, request: null };
    }
    await assertIntentSession(deps, current, pending);
    if (pending.delivered || pending.status !== 'queued' || pending.expires_at <= Date.now() || mailbox.lease.id !== input.lease_id) throw conflict();
    pending.delivered = true;
    return { version: 1, action: 'poll', lease_id: input.lease_id,
      request: { request_id: pending.request_id, operation: pending.operation, expires_at: pending.expires_at, ...(pending.operation==='resize'?{disk_gb:pending.disk_gb!}:{}) } as import('../../../../../host-setup-shared/src/contracts/customer-host-vm-control').CustomerHostVmControlRequest };
  }
  const intent = mailbox.records.get(input.request_id);
  if (!mailbox.lease || mailbox.lease.id !== input.lease_id || !intent || intent.lease !== input.lease_id ||
      !intent.delivered || intent.actor !== current.receipt.employeeId) throw conflict();
  if (input.outcome === 'accepted') {
    if (mailbox.lease.seen + heartbeatMs <= now || intent.expires_at <= now ||
        intent.status !== 'queued' && intent.status !== 'accepted') throw conflict();
    await assertIntentSession(deps, current, intent);
    if (intent.expires_at <= Date.now() || mailbox.lease?.id !== input.lease_id ||
        intent.status !== 'queued' && intent.status !== 'accepted') throw conflict();
  } else if (!['queued', 'accepted', 'failed'].includes(intent.status)) throw conflict();
  // An original native operation can fail after its admission deadline or chat
  // ends. Recording that failure grants no action and never revives admission.
  intent.status = input.outcome;
  if (input.outcome === 'accepted') mailbox.lease.state = unavailable;
  return { version: 1, action: 'ack', lease_id: input.lease_id, request_id: input.request_id, outcome: input.outcome };
}

function requestId(owner: CustomerHostVmControlOwner, context: ToolExecutionContext): string {
  // Stable across a guest process restart; the host's native journal can reject an
  // old execution even after this deliberately non-replaying memory queue clears.
  const bytes = createHash('sha256').update(JSON.stringify([key(owner), context.employeeId, context.sessionId, context.id])).digest().subarray(0, 16);
  bytes[6] = (bytes[6] & 15) | 64; bytes[8] = (bytes[8] & 63) | 128;
  const value = bytes.toString('hex');
  return `${value.slice(0, 8)}-${value.slice(8, 12)}-${value.slice(12, 16)}-${value.slice(16, 20)}-${value.slice(20)}`;
}

/** Called only through the canonical audited system tool and its normal approvals. */
async function requestVmControl(deps: Parameters<typeof authorizeCustomerGuestSession>[0],
  args: Record<string, unknown>, context?: ToolExecutionContext, resizeSurface=false) {
  const allowed = new Set(['action', 'operation', ...(resizeSurface ? ['disk_gb'] : []), 'x_aglit_ai_tool_reason', 'x_aglit_ai_risk_score', 'x_aglit_ai_approval_request', 'x_aglit_ai_tool_approval_image']);
  if (Object.keys(args).some(name => !allowed.has(name)) || args.action !== 'host_vm_control' ||
      !(resizeSurface?['status','resize']:['status','stop','restart']).includes(args.operation as string) || typeof args.x_aglit_ai_tool_reason !== 'string' || !args.x_aglit_ai_tool_reason.trim() ||
      args.x_aglit_ai_risk_score !== undefined && (!Number.isInteger(args.x_aglit_ai_risk_score) || Number(args.x_aglit_ai_risk_score) < 0 || Number(args.x_aglit_ai_risk_score) > 100) ||
      ['x_aglit_ai_approval_request', 'x_aglit_ai_tool_approval_image'].some(name => args[name] !== undefined && typeof args[name] !== 'string'))
    throw new LocalHostTargetError(400, 'invalid_host_vm_control_input');
  if(args.operation==='resize' ? !Number.isInteger(args.disk_gb)||Number(args.disk_gb)<64||Number(args.disk_gb)>1024 : args.disk_gb!==undefined)throw new LocalHostTargetError(400,'invalid_vm_resize_input');
  if (!context?.id || context.id.length > 256 || !context.employeeId || !context.sessionId || context.employeeTaskDelegation || context.persistExecution === false || context.abortSignal?.aborted) throw denied();
  const before = await scope(deps.storage);
  if (context.employeeId !== before.receipt.employeeId) throw denied();
  await authorizeCustomerGuestSession(deps, context.sessionId);
  const current = await scope(deps.storage);
  if (before.snapshot !== current.snapshot || context.abortSignal?.aborted) throw denied();
  const { mailbox } = current, now = Date.now();
  const available = !!mailbox.lease && mailbox.lease.seen + heartbeatMs > now;
  const state = available ? mailbox.lease!.state : unavailable;
  let intent: Intent | undefined;
  if (args.operation === 'status') {
    const own = [...mailbox.records.values()].filter(value => value.actor === context.employeeId && value.session === context.sessionId);
    intent = own[own.length - 1];
  } else {
    const id = requestId(current.owner, context);
    intent = mailbox.records.get(id);
    if (intent && (intent.actor !== context.employeeId || intent.session !== context.sessionId || intent.execution !== context.id || intent.operation !== args.operation || intent.disk_gb !== args.disk_gb)) throw conflict();
    if (!intent) {
      if (!available || !mailbox.lease || (args.operation === 'resize' ? !state.disk?.canResize || Number(args.disk_gb)<state.disk.diskGB+1 : args.operation === 'stop' ? !state.canStop : !state.canRestart))
        throw new LocalHostTargetError(503, 'original_host_vm_action_unavailable');
      if (mailbox.records.size >= maximumRecords || [...mailbox.records.values()].some(value => value.status === 'queued')) throw conflict();
      intent = { request_id: id, operation: args.operation as 'stop' | 'restart' | 'resize', ...(args.operation==='resize'?{disk_gb:args.disk_gb as number}:{}), status: 'queued', expires_at: now + intentMs,
        actor: context.employeeId, session: context.sessionId, execution: context.id, lease: mailbox.lease.id, delivered: false, created: now };
      mailbox.records.set(id, intent);
    }
  }
  return { action: 'host_vm_control' as const, operation: args.operation as 'status' | 'stop' | 'restart' | 'resize', available, state,
    ...(intent ? { request: { request_id: intent.request_id, operation: intent.operation, status: intent.status, expires_at: intent.expires_at, ...(intent.operation==='resize'?{disk_gb:intent.disk_gb}:{}) } } : {}) };
}

export function requestCustomerHostVmControl(deps:Parameters<typeof authorizeCustomerGuestSession>[0],args:Record<string,unknown>,context?:ToolExecutionContext){return requestVmControl(deps,args,context);}
/** Canonical resize-only tool. Legacy VM creation, paths and selectors stay retired. */
export async function requestCustomerVmDiskResize(deps:Parameters<typeof authorizeCustomerGuestSession>[0],args:Record<string,unknown>,context?:ToolExecutionContext){
 const allowed=['action','disk_gb','x_aglit_ai_tool_reason','x_aglit_ai_risk_score','x_aglit_ai_approval_request','x_aglit_ai_tool_approval_image'];
 if(!args||Object.keys(args).some(k=>!allowed.includes(k))||!['status','resize'].includes(args.action as string))throw new LocalHostTargetError(400,'invalid_vm_resize_input');
 const {action,...input}=args;const result=await requestVmControl(deps,{...input,action:'host_vm_control',operation:action},context,true);
 const {operation:_,action:__,...output}=result;return {action,...output};
}

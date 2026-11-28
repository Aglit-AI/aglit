import { randomUUID } from 'node:crypto';
import http from 'node:http';
import type { CustomerHostProductConnection } from './customer-host-product-connection';
import { customerHostVmControlOperation } from '../../desktop-app/store-controller/managed-viewer-route-policy';
import {
  parseCustomerHostVmControlExchangeInput,
  parseCustomerHostVmControlExchangeResult,
  type CustomerHostVmControlOwner,
  type CustomerHostVmControlState,
  type CustomerHostVmControlExchangeInput,
  type CustomerHostPhysicalCapacity,
  parseCustomerHostPhysicalCapacity,
} from '../../host-setup-shared/src/contracts/customer-host-vm-control';

/** Native custody supplies every target; neither UI nor guest input selects a VM. */
export interface CustomerNativeVmControls {
  owner(): Promise<CustomerHostVmControlOwner>;
  state(): Promise<CustomerHostVmControlState>;
  physicalCapacity?(): Promise<CustomerHostPhysicalCapacity>;
  resizeDisk?(diskGB:number,requestId:string):Promise<unknown>;
  execute(operation: 'start' | 'stop' | 'restart', expiresAt?: number): Promise<void>;
}

/** Pull only through the original private product connection. No host listener. */
export function startCustomerHostVmControl(deps: {
  connection(): CustomerHostProductConnection | null;
  controls(): CustomerNativeVmControls | undefined;
  active(): boolean;
  claim(receipt: { request_id: string; owner: CustomerHostVmControlOwner; operation: 'stop' | 'restart' | 'resize'; disk_gb?:number; admittedAt: number }): Promise<boolean>;
  observe(value: { request_id: string; operation: 'stop' | 'restart' | 'resize'; outcome: 'accepted' | 'failed' }): void;
}) {
  const lease = randomUUID();
  const diskPeers=new WeakSet<CustomerHostProductConnection>();
  const capacityPeers=new WeakSet<CustomerHostProductConnection>();
  let closed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pending: Promise<void> | undefined;
  let request: http.ClientRequest | undefined;
  async function exchange(connection: CustomerHostProductConnection, value: CustomerHostVmControlExchangeInput) {
    const input = parseCustomerHostVmControlExchangeInput(value);
    const operation = customerHostVmControlOperation();
    const target = new URL(operation.path, connection.url);
    if (target.protocol !== 'http:' || target.hostname !== '127.0.0.1' || target.username || target.password ||
        !connection.token || connection.isLive?.() === false) throw Error('Original private guest connection required');
    const body = Buffer.from(JSON.stringify(input));
    try {
      return await new Promise<ReturnType<typeof parseCustomerHostVmControlExchangeResult>>((resolve, reject) => {
        let length = 0;
        const chunks: Buffer[] = [];
        const current = http.request(target, { method: operation.method, signal: AbortSignal.timeout(8000), headers: {
          'content-type': 'application/json', 'content-length': body.length,
          'x-aglit-local-guest-token': connection.token,
          'x-aglit-vm-disk-control':'resize-queued-v1',
          'x-aglit-host-capacity':'raw-v1',
        } }, response => {
          response.on('data', (chunk: Buffer) => {
            length += chunk.length;
            if (length > 8192) current.destroy(Error('Native VM control response exceeds its limit'));
            else chunks.push(chunk);
          });
          response.once('error', reject);
          response.once('aborted', () => reject(Error('Guest VM control response interrupted')));
          response.once('end', () => {
            try {
              if (response.statusCode !== 200) throw Error('Guest VM controls unavailable');
              const result = parseCustomerHostVmControlExchangeResult(JSON.parse(Buffer.concat(chunks).toString('utf8')));
              if (result.lease_id !== lease || result.action !== input.action ||
                  input.action === 'ack' && (result.action !== 'ack' || result.request_id !== input.request_id || result.outcome !== input.outcome))
                throw Error('Original VM control exchange required');
              if(response.headers['x-aglit-vm-disk-control']==='resize-queued-v1')diskPeers.add(connection);
              if(response.headers['x-aglit-host-capacity']==='raw-v1')capacityPeers.add(connection);
              resolve(result);
            } catch (error) { reject(error); }
          });
        });
        request = current;
        current.setTimeout(8000, () => current.destroy(Error('Guest VM control deadline')));
        current.once('error', reject);
        current.once('close', () => { if (request === current) request = undefined; });
        current.end(body);
      });
    } finally { body.fill(0); }
  }
  async function poll() {
    if (closed || !deps.active()) return;
    const connection = deps.connection(), controls = deps.controls();
    if (!connection || !controls || connection.isLive?.() === false) return;
    const owner = await controls.owner();
    const assertOriginal = async (checkOwner = true) => {
      if (closed || !deps.active() || deps.connection() !== connection || deps.controls() !== controls || connection.isLive?.() === false ||
          checkOwner && JSON.stringify(await controls.owner()) !== JSON.stringify(owner)) throw Error('Original native VM control changed');
    };
    const state = await controls.state();
    await assertOriginal(false);
    // Older signed guests reject unknown state fields. Capability is negotiated
    // on a normal authenticated poll before advertising the optional disk state.
    const {disk:_,...legacyState}=state;
    let physicalCapacity:CustomerHostPhysicalCapacity|null=null;
    if(capacityPeers.has(connection)&&controls.physicalCapacity){
      try{physicalCapacity=parseCustomerHostPhysicalCapacity(await controls.physicalCapacity());}
      catch{/* Missing native inventory clears the observation; it never admits a build. */}
      await assertOriginal();
    }
    const result = await exchange(connection, { version: 1, action: 'poll', owner, lease_id: lease, state:diskPeers.has(connection)?state:legacyState,
      ...(capacityPeers.has(connection)?{physicalCapacity}:{}) });
    if (result.action !== 'poll' || !result.request) return;
    const intent = result.request;
    try {
      await assertOriginal();
      const current = await controls.state();
      if (Date.now() >= intent.expires_at || (intent.operation==='resize' ? !current.disk?.canResize || !controls.resizeDisk : !current[intent.operation === 'stop' ? 'canStop' : 'canRestart']))
        throw Error('Native VM control is unavailable');
      if (!await deps.claim({ request_id: intent.request_id, owner, operation: intent.operation, ...(intent.operation==='resize'?{disk_gb:intent.disk_gb}:{}), admittedAt: Date.now() }))
        throw Error('Original VM control occurrence already admitted');
      await exchange(connection, { version: 1, action: 'ack', owner, lease_id: lease,
        request_id: intent.request_id, outcome: 'accepted' });
      await assertOriginal();
      deps.observe({ request_id: intent.request_id, operation: intent.operation, outcome: 'accepted' });
      if (Date.now() >= intent.expires_at) throw Error('Native VM control intent expired');
      if(intent.operation==='resize')await controls.resizeDisk!(intent.disk_gb,intent.request_id);
      else await controls.execute(intent.operation, intent.expires_at);
    } catch {
      deps.observe({ request_id: intent.request_id, operation: intent.operation, outcome: 'failed' });
      try {
        await assertOriginal();
        await exchange(connection, { version: 1, action: 'ack', owner, lease_id: lease,
          request_id: intent.request_id, outcome: 'failed' });
      } catch { /* A disconnected guest is never completion evidence. */ }
    }
  }
  const schedule = () => {
    if (closed) return;
    timer = setTimeout(() => {
      pending = poll().catch(() => { /* Missing/stale capability remains unavailable. */ }).finally(() => {
        pending = undefined; schedule();
      });
    }, 3000);
    timer.unref();
  };
  schedule();
  return { async dispose() { closed = true; clearTimeout(timer); request?.destroy(); await pending; } };
}

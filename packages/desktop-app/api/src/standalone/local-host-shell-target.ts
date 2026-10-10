import { randomUUID } from 'node:crypto';
import type { RuntimeApi } from '@aglit-ai/types';

export interface LocalHostNativeTarget {
  capture(): Promise<string>;
  click(x: number, y: number): Promise<void>;
  dispose(): Promise<void>;
}
export class LocalHostTargetError extends Error {
  constructor(
    public readonly status: number,
    message: string
  ) {
    super(message);
  }
}

export function parseLocalHostTargetRequest(
  value: unknown
): RuntimeApi.LocalHostShellTargetRequest {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new LocalHostTargetError(400, 'invalid_target_input');
  const fields = value as Record<string, unknown>;
  const keys = Object.keys(fields).sort().join(',');
  if (fields.action === 'open' && keys === 'action') return { action: 'open' };
  if (
    fields.action === 'click' &&
    keys === 'action,target_id,x,y' &&
    typeof fields.target_id === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      fields.target_id
    ) &&
    Number.isInteger(fields.x) &&
    Number.isInteger(fields.y) &&
    (fields.x as number) >= 0 &&
    (fields.x as number) <= 8191 &&
    (fields.y as number) >= 0 &&
    (fields.y as number) <= 8191
  )
    return {
      action: 'click',
      target_id: fields.target_id,
      x: fields.x as number,
      y: fields.y as number,
    };
  if (
    (fields.action === 'view' || fields.action === 'close') &&
    keys === 'action,target_id' &&
    typeof fields.target_id === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(fields.target_id)
  )
    return { action: fields.action, target_id: fields.target_id };
  throw new LocalHostTargetError(400, 'invalid_target_input');
}

/** Private native binding; callers cannot choose a launcher, origin or OS window. */
export class LocalHostShellTargetReceiver {
  private target?: { id: string; owner: string; native: LocalHostNativeTarget };
  private queue: Promise<unknown> = Promise.resolve();
  private disposed = false;
  constructor(private readonly createTarget: () => Promise<LocalHostNativeTarget>) {}

  execute(
    owner: string,
    request: RuntimeApi.LocalHostShellTargetRequest,
    authorize: () => Promise<void>
  ): Promise<RuntimeApi.LocalHostShellTargetResult> {
    const run = this.queue.then(async () => {
      request = parseLocalHostTargetRequest(request);
      if (!owner) throw new LocalHostTargetError(401, 'live_local_owner_required');
      if (this.disposed) throw new LocalHostTargetError(503, 'target_receiver_disposed');
      if (this.target && this.target.owner !== owner)
        throw new LocalHostTargetError(403, 'target_owner_mismatch');
      const checkAuthorization = async () => {
        try {
          await authorize();
          if (this.disposed) throw new LocalHostTargetError(503, 'target_receiver_disposed');
        } catch (error) {
          // Revoke only this owner's target. Detach before cleanup so a failing
          // native dispose cannot make an expired capability usable again.
          const revoked = this.target?.owner === owner ? this.target : undefined;
          if (revoked) this.target = undefined;
          try {
            await revoked?.native.dispose();
          } catch {
            // Preserve the authorization denial; the opaque target is revoked.
          }
          throw error;
        }
      };
      await checkAuthorization();
      if (request.action === 'open') {
        if (!this.target) {
          const native = await this.createTarget();
          this.target = { id: randomUUID(), owner, native };
          await checkAuthorization();
        }
      } else if (!this.target || this.target.id !== request.target_id) {
        throw new LocalHostTargetError(404, 'target_unavailable');
      }
      const target = this.target!;
      const result: RuntimeApi.LocalHostShellTargetResult = {
        target_id: target.id,
        state: 'open',
        route: '/setup/local-employee',
      };
      if (request.action === 'view') result.image_base64 = await target.native.capture();
      if (request.action === 'click') {
        await target.native.click(request.x, request.y);
        result.input_dispatched = true;
      }
      if (request.action === 'close') {
        this.target = undefined;
        await target.native.dispose();
        result.state = 'closed';
      }
      // Never return pixels or a successful dispatch after owner revocation
      // during an asynchronous native operation.
      await checkAuthorization();
      return result;
    });
    this.queue = run.catch(() => undefined);
    return run;
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    await this.queue;
    if (this.target) await this.target.native.dispose();
    this.target = undefined;
  }
}

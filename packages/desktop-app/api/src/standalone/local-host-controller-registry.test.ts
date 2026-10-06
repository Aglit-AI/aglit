/** @jest-environment node */
import crypto from 'node:crypto';
import { IsolatedHostSessionCallbackRegistry } from './local-host-controller-registry';
import type { HostControllerSessionScope } from './local-host-controller-contract';

describe('isolated callbacks (fixture principal; no canonical publication)', () => {
  const original = {},
    foreign = {};
  let now: number;
  let live: HostControllerSessionScope | undefined;
  let caller: HostControllerSessionScope | undefined;
  let registry: IsolatedHostSessionCallbackRegistry;
  let target: string;
  let authorize: jest.Mock, execute: jest.Mock, revoke: jest.Mock;
  beforeEach(() => {
    now = 1000000;
    live = {
      host_binding: 'fixture-host',
      task_id: 'fixture-task',
      session_id: 'fixture-session',
      owner_id: 'fixture-owner',
      owner_email: 'fixture@example.invalid',
      approved_build_sha256: 'a'.repeat(64),
      approved_config_sha256: 'b'.repeat(64),
      issued_at: now,
      expires_at: now + 10000,
    };
    caller = { ...live, session_id: 'foreign' };
    target = crypto.randomUUID();
    authorize = jest.fn(async context =>
      context === original ? live : context === foreign ? caller : undefined
    );
    execute = jest.fn(async () => ({
      state: 'viewed',
      target_id: target,
      image_base64: 'fixture-png',
    }));
    revoke = jest.fn(async () => undefined);
    registry = new IsolatedHostSessionCallbackRegistry(authorize, () => now);
  });
  afterEach(async () => {
    await registry.dispose();
  });
  const register = () => registry.register(live!, target, execute, original, revoke);
  const view = (context = original) =>
    registry.dispatch(context, { action: 'view', target_id: target });
  test('missing adapters deny before resolver or callback', async () => {
    await expect(
      new IsolatedHostSessionCallbackRegistry().register(live!, target, execute, original, revoke)
    ).rejects.toThrow('host_registry_adapters_required');
    await expect(registry.register(live!, target, execute, original)).rejects.toThrow(
      'host_registry_adapters_required'
    );
    expect(authorize).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();
  });
  test('unknown fields, non-target operations and unbound targets deny before resolver', async () => {
    await register();
    authorize.mockClear();
    await expect(
      registry.dispatch(original, {
        action: 'click',
        target_id: target,
        x: 1,
        y: 1,
        window_id: 'claimed',
      })
    ).rejects.toThrow('invalid_registered_target_input');
    await expect(registry.dispatch(original, { action: 'start' })).rejects.toThrow(
      'invalid_registered_target_input'
    );
    await expect(
      registry.dispatch(original, { action: 'view', target_id: crypto.randomUUID() })
    ).rejects.toThrow('host_target_unavailable');
    expect(authorize).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();
  });
  test('foreign owner/session/task/host/build cannot dispatch or revoke the original', async () => {
    await register();
    for (const patch of [
      { owner_id: 'foreign' },
      { session_id: 'foreign' },
      { task_id: 'foreign' },
      { host_binding: 'foreign' },
      { approved_build_sha256: 'c'.repeat(64) },
    ]) {
      caller = { ...live!, ...patch };
      await expect(view(foreign)).rejects.toThrow('host_target_session_mismatch');
    }
    expect(execute).not.toHaveBeenCalled();
    expect(revoke).not.toHaveBeenCalled();
    await expect(view()).resolves.toMatchObject({ state: 'viewed' });
  });
  test('revoked original approval removes callbacks and invokes cleanup once', async () => {
    const registration = await register();
    live = undefined;
    await expect(view()).rejects.toThrow('host_registration_revoked');
    expect(execute).not.toHaveBeenCalled();
    expect(revoke).toHaveBeenCalledTimes(1);
    await registration.unregister();
    await registry.dispose();
    expect(revoke).toHaveBeenCalledTimes(1);
    await expect(view()).rejects.toThrow('host_target_unavailable');
  });
  test('revocation during callback suppresses captured result', async () => {
    await register();
    execute.mockImplementationOnce(async () => {
      live = undefined;
      return { state: 'viewed', target_id: target, image_base64: 'must-not-export' };
    });
    await expect(view()).rejects.toThrow('host_registration_revoked');
    expect(revoke).toHaveBeenCalledTimes(1);
  });
  test('expiry denies before callback and triggers owned cleanup', async () => {
    await register();
    now += 10000;
    await expect(view()).rejects.toThrow('host_registration_revoked');
    expect(execute).not.toHaveBeenCalled();
    expect(revoke).toHaveBeenCalledTimes(1);
  });
  test('duplicate registration cannot replace callback; unregister is idempotent', async () => {
    const registration = await register();
    await expect(register()).rejects.toThrow('host_target_already_registered');
    await registration.unregister();
    await registration.unregister();
    expect(revoke).not.toHaveBeenCalled();
    await expect(view()).rejects.toThrow('host_target_unavailable');
  });
  test('shutdown while approval resolves cannot install a callback', async () => {
    let finishApproval!: (scope: HostControllerSessionScope) => void;
    authorize.mockImplementationOnce(
      () =>
        new Promise(resolve => {
          finishApproval = resolve;
        })
    );
    const pending = register();
    await registry.dispose();
    finishApproval(live!);
    await expect(pending).rejects.toThrow('host_registration_unavailable');
    expect(execute).not.toHaveBeenCalled();
    await expect(view()).rejects.toThrow('host_target_unavailable');
  });
  test('caller approval revoked during callback suppresses captured output', async () => {
    caller = { ...live! };
    await register();
    execute.mockImplementationOnce(async () => {
      caller = undefined;
      return { state: 'viewed', target_id: target, image_base64: 'must-not-export' };
    });
    await expect(view(foreign)).rejects.toThrow('host_target_session_revoked');
    expect(revoke).not.toHaveBeenCalled();
    await expect(view()).resolves.toMatchObject({ state: 'viewed' });
  });
  test('shortened approval cannot be renewed by a later longer lease', async () => {
    await register();
    live = { ...live!, expires_at: now + 1000 };
    await view();
    live = { ...live, expires_at: now + 10000 };
    now += 1000;
    await expect(view()).rejects.toThrow('host_registration_revoked');
    expect(execute).toHaveBeenCalledTimes(1);
    expect(revoke).toHaveBeenCalledTimes(1);
  });
  test('invalid clock fails closed before native effects', async () => {
    await register();
    now = Number.NaN;
    await expect(view()).rejects.toThrow('host_registration_revoked');
    expect(execute).not.toHaveBeenCalled();
    expect(revoke).toHaveBeenCalledTimes(1);
  });
});

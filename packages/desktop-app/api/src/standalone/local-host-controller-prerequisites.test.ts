/** @jest-environment node */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ProtectedHostControllerIssuer } from './local-host-controller-issuer';
import { HostControllerAuthority } from './local-host-controller-authorization';
import type { AuthorizedHostControllerOperation } from './local-host-controller-authorization';
import { HostControllerSessionBridge } from './local-host-controller-session';
import { IsolatedHostSessionCallbackRegistry } from './local-host-controller-registry';
import { LocalHostController } from './local-host-controller';
import { LocalHostShellTargetReceiver } from './local-host-shell-target';
import type { HostControllerSessionScope } from './local-host-controller-contract';
jest.mock('../services/user/local-host-hardware', () => ({
  readNativePhysicalHost: jest.fn(async () => ({ hardwareModel: 'Macmini9,1' })),
}));
jest.mock('./local-host-shell-profile', () => ({ assertUnmanagedHostShellEnvironment: jest.fn() }));
import { readNativePhysicalHost } from '../services/user/local-host-hardware';

describe('source prerequisite adapters (fixtures; no physical installation proof)', () => {
  let directory: string;
  const now = 1000000;
  const scope: HostControllerSessionScope = {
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
  // Explicit encryption fixture, not macOS custody evidence.
  const wrappingKey = crypto.randomBytes(32);
  const protection = {
    isEncryptionAvailable: () => true,
    encryptString(value: string) {
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv('aes-256-gcm', wrappingKey, iv);
      const data = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), data]);
    },
    decryptString(value: Buffer) {
      const decipher = crypto.createDecipheriv('aes-256-gcm', wrappingKey, value.subarray(0, 12));
      decipher.setAuthTag(value.subarray(12, 28));
      return Buffer.concat([decipher.update(value.subarray(28)), decipher.final()]).toString();
    },
  };
  beforeEach(() => {
    directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agli2564-issuer-')));
    fs.chmodSync(directory, 0o700);
    jest.mocked(readNativePhysicalHost).mockResolvedValue({ hardwareModel: 'Macmini9,1' } as never);
  });
  afterEach(() => {
    fs.rmSync(directory, { recursive: true, force: true });
  });
  async function setup() {
    const issuer = new ProtectedHostControllerIssuer(directory, protection);
    const metadata = await issuer.provision();
    const ledger = path.join(directory, 'ledger');
    fs.mkdirSync(ledger, { mode: 0o700 });
    const authority = new HostControllerAuthority(
      {
        issuerPublicKey: metadata.public_key,
        hostBinding: scope.host_binding,
        approvedBuildSha256: scope.approved_build_sha256,
        approvedConfigSha256: scope.approved_config_sha256,
        nonceDirectory: ledger,
      },
      () => now
    );
    return { issuer, metadata, authority };
  }
  test('missing OS custody denies before key generation', async () => {
    await expect(new ProtectedHostControllerIssuer(directory).provision()).rejects.toThrow(
      'host_issuer_os_custody_required'
    );
    expect(fs.readdirSync(directory)).toEqual([]);
  });
  test('nonphysical host denies before any key file', async () => {
    jest.mocked(readNativePhysicalHost).mockRejectedValueOnce(new Error('physical_host_required'));
    await expect(
      new ProtectedHostControllerIssuer(directory, protection).provision()
    ).rejects.toThrow('physical_host_required');
    expect(fs.readdirSync(directory)).toEqual([]);
  });
  test('provision persists encrypted private custody and never overwrites', async () => {
    const { issuer, metadata } = await setup();
    const file = path.join(directory, 'isolated-controller-issuer.enc');
    const original = fs.readFileSync(file);
    expect(original.toString()).not.toContain('PRIVATE KEY');
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    expect(issuer.getMetadata()).toEqual(metadata);
    await expect(issuer.provision()).rejects.toThrow('host_issuer_already_provisioned');
    expect(fs.readFileSync(file).equals(original)).toBe(true);
  });
  test('custody rejects permissive files and symlinks', async () => {
    const { issuer } = await setup();
    const file = path.join(directory, 'isolated-controller-issuer.enc');
    fs.chmodSync(file, 0o644);
    expect(() => issuer.getMetadata()).toThrow('private_host_issuer_file_required');
    fs.renameSync(file, file + '.old');
    fs.symlinkSync(file + '.old', file);
    expect(() => issuer.getMetadata()).toThrow();
  });
  test('only installation-pinned key signs exact single-use request', async () => {
    const { issuer, metadata, authority } = await setup();
    const other = crypto
      .generateKeyPairSync('ed25519')
      .publicKey.export({ format: 'pem', type: 'spki' })
      .toString();
    expect(() => issuer.signApprovedRequest(scope, { action: 'start' }, other, now)).toThrow(
      'host_issuer_not_approved'
    );
    const header = issuer.signApprovedRequest(scope, { action: 'start' }, metadata.public_key, now);
    expect(() =>
      authority.authorize(header, { action: 'register', bootstrap_id: crypto.randomUUID() })
    ).toThrow('bootstrap_binding_mismatch');
    expect(authority.authorize(header, { action: 'start' }).claims.owner_id).toBe(scope.owner_id);
    expect(() => authority.authorize(header, { action: 'start' })).toThrow(
      'bootstrap_grant_replayed'
    );
  });
  test('scope with extra authority fields or expired clock cannot sign', async () => {
    const { issuer, metadata } = await setup();
    expect(() =>
      issuer.signApprovedRequest(
        { ...scope, role: 'manager' } as HostControllerSessionScope,
        { action: 'start' },
        metadata.public_key,
        now
      )
    ).toThrow('approved_live_host_session_required');
    expect(() =>
      issuer.signApprovedRequest(scope, { action: 'start' }, metadata.public_key, NaN)
    ).toThrow('approved_live_host_session_required');
    expect(() =>
      issuer.signApprovedRequest(scope, { action: 'start' }, metadata.public_key, scope.expires_at)
    ).toThrow('approved_live_host_session_required');
  });
  test('missing canonical adapters denies before any signing/controller side effect', async () => {
    const { issuer, metadata, authority } = await setup();
    const execute = jest.fn();
    const bridge = new HostControllerSessionBridge(issuer, metadata.public_key, authority, {
      execute,
    } as unknown as LocalHostController);
    await expect(bridge.execute({}, { action: 'start' })).rejects.toThrow(
      'canonical_host_session_adapters_required'
    );
    expect(execute).not.toHaveBeenCalled();
  });
  test('unknown input rejects before backend resolver and startup', async () => {
    const { issuer, metadata, authority } = await setup();
    const authorize = jest.fn(async () => scope);
    const execute = jest.fn();
    const bridge = new HostControllerSessionBridge(
      issuer,
      metadata.public_key,
      authority,
      { execute } as unknown as LocalHostController,
      authorize,
      { register: jest.fn() }
    );
    await expect(bridge.execute({}, { action: 'start', owner_id: scope.owner_id })).rejects.toThrow(
      'invalid_controller_input'
    );
    expect(authorize).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();
  });
  test('revocation during native work prevents canonical publication and disposes child', async () => {
    const { issuer, metadata, authority } = await setup();
    let live: HostControllerSessionScope | undefined = scope;
    const execute = jest.fn(async (operation: AuthorizedHostControllerOperation) => {
      authority.take(operation);
      live = undefined;
      return { state: 'registered', target_id: crypto.randomUUID() };
    });
    const dispose = jest.fn(async () => undefined);
    const register = jest.fn();
    const bridge = new HostControllerSessionBridge(
      issuer,
      metadata.public_key,
      authority,
      { execute, dispose } as unknown as LocalHostController,
      async () => live,
      { register },
      () => now
    );
    await expect(
      bridge.execute({}, { action: 'register', bootstrap_id: crypto.randomUUID() })
    ).rejects.toThrow('host_session_revoked_during_operation');
    expect(register).not.toHaveBeenCalled();
    expect(dispose).toHaveBeenCalledTimes(1);
  });
  test('real controller and target receiver enforce opaque registered callbacks and cleanup', async () => {
    const { issuer, metadata, authority } = await setup();
    const click = jest.fn(async () => undefined);
    const nativeDispose = jest.fn(async () => undefined);
    const receiver = new LocalHostShellTargetReceiver(async () => ({
      capture: async () => 'fixture-png',
      click,
      dispose: nativeDispose,
    }));
    let nativeTargetId: string | undefined;
    const controller = new LocalHostController(
      authority,
      {
        start: async () => ({
          consentUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
          dispose: () => receiver.dispose(),
          ready: Promise.resolve({
            metadata: {
              surface: 'isolated-local-host',
              host: {
                platform: 'darwin',
                hardwareModel: 'Macmini9,1',
                hardwareDisplayName: 'Macmini9,1',
                provenance: 'native-physical-host',
              },
              owner: { id: scope.owner_id, email: scope.owner_email },
              capabilities: {
                configuration: false,
                onDevice: false,
                guestActivation: false,
                inference: false,
                publishing: false,
              },
            },
            execute: async request => {
              const result = await receiver.execute(scope.owner_id, request, async () => undefined);
              nativeTargetId = result.target_id;
              return result;
            },
          }),
        }),
      },
      () => now
    );
    const unregister = jest.fn(async () => undefined);
    let callback: ((context: unknown, request: unknown) => Promise<unknown>) | undefined;
    const registry = new IsolatedHostSessionCallbackRegistry(
      async () => scope,
      () => now
    );
    const bridge = new HostControllerSessionBridge(
      issuer,
      metadata.public_key,
      authority,
      controller,
      async () => scope,
      {
        register: async (boundScope, target, handler, context, onRevoked) => {
          const registration = await registry.register(
            boundScope,
            target,
            handler,
            context,
            onRevoked
          );
          callback = (ctx, input) => registry.dispatch(ctx, input);
          return {
            unregister: async () => {
              await registration.unregister();
              await unregister();
            },
          };
        },
      },
      () => now
    );
    const start = await bridge.execute({}, { action: 'start' });
    const registered = await bridge.execute(
      {},
      { action: 'register', bootstrap_id: (start as { bootstrap_id: string }).bootstrap_id }
    );
    const publicTargetId = (registered as { target_id: string }).target_id;
    expect(publicTargetId).not.toBe(nativeTargetId);
    await expect(
      callback!({}, { action: 'click', target_id: nativeTargetId, x: 1, y: 1 })
    ).rejects.toThrow('host_target_unavailable');
    await expect(
      callback!(
        {},
        { action: 'click', target_id: publicTargetId, x: 1, y: 1, windowId: 'claimed-os-window' }
      )
    ).rejects.toThrow('invalid_registered_target_input');
    expect(click).not.toHaveBeenCalled();
    await expect(
      callback!({}, { action: 'click', target_id: publicTargetId, x: 1, y: 1 })
    ).resolves.toMatchObject({
      state: 'clicked',
      target_id: publicTargetId,
      input_dispatched: true,
    });
    await expect(
      callback!({}, { action: 'view', target_id: publicTargetId })
    ).resolves.toMatchObject({
      state: 'viewed',
      target_id: publicTargetId,
      image_base64: 'fixture-png',
    });
    await callback!({}, { action: 'close', target_id: publicTargetId });
    expect(nativeDispose).toHaveBeenCalledTimes(1);
    expect(unregister).toHaveBeenCalledTimes(1);
  });
  test('backend reauthorization failure after native operation disposes child', async () => {
    const { issuer, metadata, authority } = await setup();
    const execute = jest.fn(async (operation: AuthorizedHostControllerOperation) => {
      authority.take(operation);
      return { state: 'registered', target_id: crypto.randomUUID() };
    });
    const dispose = jest.fn(async () => undefined);
    const authorize = jest
      .fn()
      .mockResolvedValueOnce(scope)
      .mockRejectedValueOnce(new Error('principal_session_ended'));
    const register = jest.fn();
    const bridge = new HostControllerSessionBridge(
      issuer,
      metadata.public_key,
      authority,
      { execute, dispose } as unknown as LocalHostController,
      authorize,
      { register },
      () => now
    );
    await expect(
      bridge.execute({}, { action: 'register', bootstrap_id: crypto.randomUUID() })
    ).rejects.toThrow('principal_session_ended');
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(register).not.toHaveBeenCalled();
  });
  test('canonical registration failure disposes child and rejects subsequent operations', async () => {
    const { issuer, metadata, authority } = await setup();
    const execute = jest.fn(async (operation: AuthorizedHostControllerOperation) => {
      authority.take(operation);
      return { state: 'registered', target_id: crypto.randomUUID() };
    });
    const dispose = jest.fn(async () => undefined);
    const bridge = new HostControllerSessionBridge(
      issuer,
      metadata.public_key,
      authority,
      { execute, dispose } as unknown as LocalHostController,
      async () => scope,
      {
        register: async () => {
          throw new Error('canonical_registry_unavailable');
        },
      },
      () => now
    );
    await expect(
      bridge.execute({}, { action: 'register', bootstrap_id: crypto.randomUUID() })
    ).rejects.toThrow('canonical_registry_unavailable');
    expect(dispose).toHaveBeenCalledTimes(1);
    await expect(bridge.execute({}, { action: 'start' })).rejects.toThrow(
      'host_session_bridge_disposed'
    );
  });
  test('registered callbacks reauthorize and reject cross-session owner before dispatch; revocation cleans owned resources', async () => {
    const { issuer, metadata, authority } = await setup();
    const target = crypto.randomUUID();
    let live: HostControllerSessionScope | undefined = scope;
    const execute = jest.fn(async (op: AuthorizedHostControllerOperation) => {
      authority.take(op);
      return op.request.action === 'start'
        ? {
            state: 'awaiting_owner',
            bootstrap_id: crypto.randomUUID(),
            consent_url: 'https://accounts.google.com/',
          }
        : { state: 'registered', target_id: target };
    });
    const dispose = jest.fn(async () => undefined);
    const unregister = jest.fn(async () => undefined);
    const register = jest.fn(
      async (
        _scope: Readonly<HostControllerSessionScope>,
        _target: string,
        _callback: (ctx: unknown, input: unknown) => Promise<unknown>
      ) => ({ unregister })
    );
    const bridge = new HostControllerSessionBridge(
      issuer,
      metadata.public_key,
      authority,
      { execute, dispose } as unknown as LocalHostController,
      async () => live,
      { register },
      () => now
    );
    const start = await bridge.execute({}, { action: 'start' });
    await bridge.execute(
      {},
      { action: 'register', bootstrap_id: (start as { bootstrap_id: string }).bootstrap_id }
    );
    expect(register).toHaveBeenCalledTimes(1);
    const callback = register.mock.calls[0][2] as unknown as (
      ctx: unknown,
      input: unknown
    ) => Promise<unknown>;
    live = { ...scope, session_id: 'different' };
    await expect(callback({}, { action: 'view', target_id: target })).rejects.toThrow(
      'host_session_binding_mismatch'
    );
    live = undefined;
    await expect(callback({}, { action: 'click', target_id: target, x: 1, y: 1 })).rejects.toThrow(
      'approved_live_host_session_required'
    );
    expect(execute).toHaveBeenCalledTimes(2);
    expect(unregister).toHaveBeenCalledTimes(1);
    expect(dispose).toHaveBeenCalledTimes(1);
    await bridge.dispose();
    expect(unregister).toHaveBeenCalledTimes(1);
    expect(dispose).toHaveBeenCalledTimes(1);
  });
  test('principal resolver failure before dispatch revokes an existing registration', async () => {
    const { issuer, metadata, authority } = await setup();
    const target = crypto.randomUUID();
    const execute = jest.fn(async (op: AuthorizedHostControllerOperation) => {
      authority.take(op);
      return { state: 'registered', target_id: target };
    });
    const dispose = jest.fn(async () => undefined);
    const unregister = jest.fn(async () => undefined);
    const authorize = jest.fn(async (): Promise<HostControllerSessionScope | undefined> => scope);
    const bridge = new HostControllerSessionBridge(
      issuer,
      metadata.public_key,
      authority,
      { execute, dispose } as unknown as LocalHostController,
      authorize,
      { register: async () => ({ unregister }) },
      () => now
    );
    await bridge.execute({}, { action: 'register', bootstrap_id: crypto.randomUUID() });
    authorize.mockRejectedValueOnce(new Error('principal_unavailable'));
    await expect(bridge.execute({}, { action: 'view', target_id: target })).rejects.toThrow(
      'principal_unavailable'
    );
    expect(execute).toHaveBeenCalledTimes(1);
    expect(unregister).toHaveBeenCalledTimes(1);
    expect(dispose).toHaveBeenCalledTimes(1);
    await expect(bridge.execute({}, { action: 'view', target_id: target })).rejects.toThrow(
      'host_session_bridge_disposed'
    );
    await bridge.dispose();
    expect(dispose).toHaveBeenCalledTimes(1);
  });
  test('revocation while publishing registration unregisters before returning the target', async () => {
    const { issuer, metadata, authority } = await setup();
    let live: HostControllerSessionScope | undefined = scope;
    const execute = jest.fn(async (op: AuthorizedHostControllerOperation) => {
      authority.take(op);
      return { state: 'registered', target_id: crypto.randomUUID() };
    });
    const dispose = jest.fn(async () => undefined);
    const unregister = jest.fn(async () => undefined);
    const bridge = new HostControllerSessionBridge(
      issuer,
      metadata.public_key,
      authority,
      { execute, dispose } as unknown as LocalHostController,
      async () => live,
      {
        register: async () => {
          live = undefined;
          return { unregister };
        },
      },
      () => now
    );
    await expect(
      bridge.execute({}, { action: 'register', bootstrap_id: crypto.randomUUID() })
    ).rejects.toThrow('host_session_revoked_during_registration');
    expect(unregister).toHaveBeenCalledTimes(1);
    expect(dispose).toHaveBeenCalledTimes(1);
  });
});

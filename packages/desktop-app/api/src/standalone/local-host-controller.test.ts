/** @jest-environment node */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { EventEmitter } from 'node:events';
import { fork } from 'node:child_process';
import type { AddressInfo } from 'node:net';
import {
  HostControllerAuthority,
  canonicalControllerJson,
  controllerRequestHash,
  type HostControllerTrust,
} from './local-host-controller-authorization';
import { LocalHostController, createLocalHostControllerApp } from './local-host-controller';
import {
  hostControllerOperationPath,
  type HostControllerGrantClaims,
  type HostControllerRequest,
} from './local-host-controller-contract';
import { readNativePhysicalHost } from '../services/user/local-host-hardware';
import {
  ApprovedHostControllerLauncher,
  fingerprintApprovedHostBuild,
} from './local-host-controller-launcher';
import { readHostControllerInstallation } from './local-host-controller-installation';

jest.mock('node:child_process', () => ({ fork: jest.fn() }));

jest.mock('../services/user/local-host-hardware', () => ({
  readNativePhysicalHost: jest.fn().mockResolvedValue({
    platform: 'darwin',
    hardwareModel: 'Macmini9,1',
    hardwareDisplayName: 'Macmini9,1',
    provenance: 'native-physical-host',
  }),
}));
const keys = crypto.generateKeyPairSync('ed25519');
const otherKeys = crypto.generateKeyPairSync('ed25519');
const publicKey = keys.publicKey.export({ type: 'spki', format: 'pem' }).toString();
const envKeys = [
  'NODE_ENV',
  'AGLIT_MANAGED_DEVICE',
  'AGLIT_MANAGED_RUNTIME',
  'AGLIT_LOCAL_GUEST',
  'AGLIT_MANAGED_DEVICE_ID',
  'AGLIT_REMOTE_ACCESS_DEVICE_ID',
  'AGLIT_DEPLOY_GENERATION_ID',
  'AGLIT_RUNTIME_SUPERVISOR_MAIN_PORT',
  'AGLIT_REMOTE_ACCESS_ENABLED',
  'AGLIT_REMOTE_TUNNELS_ENABLED',
];
let root: string;
let trust: HostControllerTrust;
let authority: HostControllerAuthority;
let controller: LocalHostController;
let launch: jest.Mock;
let executeNative: jest.Mock;
let disposeNative: jest.Mock;
let saved: Record<string, string | undefined>;
let now: number;
function grant(
  input: HostControllerRequest,
  patch: Partial<HostControllerGrantClaims> = {},
  signer = keys.privateKey
): string {
  const claims: HostControllerGrantClaims = {
    version: 1,
    scope: 'isolated-host-setup',
    host_binding: 'physical-host-approved',
    task_id: 'host-task',
    session_id: 'original-session',
    owner_id: 'fresh-owner',
    owner_email: 'owner@example.test',
    approved_build_sha256: 'a'.repeat(64),
    approved_config_sha256: 'b'.repeat(64),
    request_sha256: controllerRequestHash(input),
    nonce: crypto.randomUUID(),
    issued_at: now - 100,
    expires_at: now + 60000,
    ...patch,
  };
  const payload = Buffer.from(canonicalControllerJson(claims)).toString('base64url');
  const signature = crypto
    .sign(null, Buffer.from('aglit-isolated-host-controller/v1\n' + payload), signer)
    .toString('base64url');
  return 'Bearer v1.' + payload + '.' + signature;
}
beforeEach(() => {
  now = Date.now();
  saved = Object.fromEntries(envKeys.map(key => [key, process.env[key]]));
  envKeys.forEach(key => delete process.env[key]);
  Object.assign(process.env, {
    NODE_ENV: 'development',
    AGLIT_REMOTE_ACCESS_ENABLED: '0',
    AGLIT_REMOTE_TUNNELS_ENABLED: '0',
  });
  root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'aglit-controller-test-'));
  fs.chmodSync(root, 0o700);
  trust = {
    issuerPublicKey: publicKey,
    hostBinding: 'physical-host-approved',
    approvedBuildSha256: 'a'.repeat(64),
    approvedConfigSha256: 'b'.repeat(64),
    nonceDirectory: root,
  };
  authority = new HostControllerAuthority(trust, () => now);
  const nativeId = crypto.randomUUID();
  executeNative = jest.fn().mockImplementation(async request => ({
    target_id: nativeId,
    state: 'open',
    route: '/setup/local-employee',
    ...(request.action === 'view' ? { image_base64: 'native-png' } : {}),
    ...(request.action === 'click' ? { input_dispatched: true } : {}),
  }));
  disposeNative = jest.fn().mockResolvedValue(undefined);
  launch = jest.fn().mockResolvedValue({
    consentUrl: 'https://accounts.google.com/o/oauth2/v2/auth?state=test',
    ready: Promise.resolve({
      metadata: {
        surface: 'isolated-local-host',
        host: {
          platform: 'darwin',
          hardwareModel: 'Macmini9,1',
          hardwareDisplayName: 'Macmini9,1',
          provenance: 'native-physical-host',
        },
        owner: { id: 'fresh-owner', email: 'owner@example.test' },
        capabilities: {
          configuration: false,
          onDevice: false,
          guestActivation: false,
          inference: false,
          publishing: false,
        },
      },
      execute: executeNative,
    }),
    dispose: disposeNative,
  });
  controller = new LocalHostController(authority, { start: launch }, () => now);
  jest.mocked(readNativePhysicalHost).mockClear();
});
afterEach(async () => {
  await controller.dispose();
  fs.rmSync(root, { recursive: true, force: true });
  envKeys.forEach(key => {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  });
});
async function operation(
  request: HostControllerRequest,
  patch: Partial<HostControllerGrantClaims> = {}
) {
  return controller.execute(authority.authorize(grant(request, patch), request));
}
it('denies absent trust, claimed scope and foreign signatures without ledger or launch effects', () => {
  const request = { action: 'start' } as const;
  expect(() => new HostControllerAuthority().authorize(grant(request), request)).toThrow(
    'disabled'
  );
  expect(() => authority.authorize(undefined, request)).toThrow('required');
  expect(() => authority.authorize(grant(request, {}, otherKeys.privateKey), request)).toThrow(
    'invalid'
  );
  expect(() =>
    authority.authorize(grant(request, { host_binding: 'foreign-host' }), request)
  ).toThrow('binding');
  expect(fs.readdirSync(root)).toEqual([]);
  expect(launch).not.toHaveBeenCalled();
});
it('rejects unknown input and tampered request/build/config/time before nonce consumption', () => {
  const request = { action: 'start' } as const;
  expect(() => authority.authorize(grant(request), { action: 'start', command: 'any' })).toThrow(
    'input'
  );
  for (const patch of [
    { approved_build_sha256: 'c'.repeat(64) },
    { approved_config_sha256: 'c'.repeat(64) },
    { request_sha256: 'c'.repeat(64) },
    { expires_at: now },
    { issued_at: now + 1 },
    { issued_at: now - 400000, expires_at: now + 1000 },
  ])
    expect(() => authority.authorize(grant(request, patch), request)).toThrow();
  expect(fs.readdirSync(root)).toEqual([]);
});
it('persists single-use grants across new authority instances and prevents proof-object reuse', async () => {
  const request = { action: 'start' } as const;
  const header = grant(request);
  const verified = authority.authorize(header, request);
  expect(() => new HostControllerAuthority(trust, () => now).authorize(header, request)).toThrow(
    'replayed'
  );
  await controller.execute(verified);
  await expect(controller.execute(verified)).rejects.toThrow('verified');
  expect(launch).toHaveBeenCalledTimes(1);
});
it('denies public ledger permissions and invalid clocks', () => {
  const request = { action: 'start' } as const;
  fs.chmodSync(root, 0o755);
  expect(() => authority.authorize(grant(request), request)).toThrow('private');
  fs.chmodSync(root, 0o700);
  expect(() =>
    new HostControllerAuthority(trust, () => NaN).authorize(grant(request), request)
  ).toThrow('clock');
  expect(fs.readdirSync(root)).toEqual([]);
});
it('pins installation trust even when its caller mutates the original object', () => {
  trust.hostBinding = 'foreign-host';
  trust.approvedBuildSha256 = 'c'.repeat(64);
  trust.nonceDirectory = '/unapproved/nonces';
  const request = { action: 'start' } as const;
  expect(authority.authorize(grant(request), request).claims.host_binding).toBe(
    'physical-host-approved'
  );
  expect(fs.readdirSync(root)).toHaveLength(1);
});
it('creates only an owner-bound opaque registration and denies other signed sessions', async () => {
  const started = await operation({ action: 'start' });
  if (started.state !== 'awaiting_owner') throw new Error('wrong state');
  expect(executeNative).not.toHaveBeenCalled();
  await expect(
    operation(
      { action: 'register', bootstrap_id: started.bootstrap_id },
      { session_id: 'other-session' }
    )
  ).rejects.toThrow('owner');
  const registered = await operation({ action: 'register', bootstrap_id: started.bootstrap_id });
  if (registered.state !== 'registered') throw new Error('wrong state');
  expect(registered.target_id).not.toBe((await executeNative.mock.results[0].value).target_id);
  const viewed = await operation({ action: 'view', target_id: registered.target_id });
  expect(viewed.state).toBe('viewed');
  expect(viewed).not.toHaveProperty('metadata');
  const closed = await operation({ action: 'close', target_id: registered.target_id });
  expect(closed.state).toBe('closed');
  expect(disposeNative).toHaveBeenCalledTimes(1);
});
it('denies real guest provenance and expires queued authority before launcher effects', async () => {
  jest.mocked(readNativePhysicalHost).mockRejectedValueOnce(new Error('physical Mac denied'));
  await expect(operation({ action: 'start' })).rejects.toThrow('physical');
  expect(launch).not.toHaveBeenCalled();
  const request = { action: 'start' } as const;
  const verified = authority.authorize(grant(request), request);
  now += 60001;
  await expect(controller.execute(verified)).rejects.toThrow('expired');
  expect(launch).not.toHaveBeenCalled();
});
it('rejects mismatched native owner and releases only the owned child', async () => {
  const handle = await launch();
  (await handle.ready).metadata.owner.id = 'foreign-owner';
  launch.mockClear();
  const started = await operation({ action: 'start' });
  if (started.state !== 'awaiting_owner') throw new Error('wrong state');
  await expect(
    operation({ action: 'register', bootstrap_id: started.bootstrap_id })
  ).rejects.toThrow('owner');
  expect(executeNative).not.toHaveBeenCalled();
  expect(disposeNative).toHaveBeenCalledTimes(1);
});
it('authenticates the real HTTP controller route before launcher side effects', async () => {
  const app = createLocalHostControllerApp(authority, controller);
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  try {
    const url =
      'http://127.0.0.1:' + (server.address() as AddressInfo).port + hostControllerOperationPath;
    const post = (body: unknown, authorization?: string) =>
      new Promise<number>((resolve, reject) => {
        const req = http.request(
          url,
          {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              ...(authorization ? { authorization } : {}),
            },
          },
          res => {
            res.resume();
            res.once('end', () => resolve(res.statusCode!));
          }
        );
        req.once('error', reject);
        req.end(JSON.stringify(body));
      });
    const request = { action: 'start' } as const;
    expect(await post(request)).toBe(401);
    expect(await post({ ...request, environment: {} }, grant(request))).toBe(400);
    expect(launch).not.toHaveBeenCalled();
    expect(await post(request, grant(request))).toBe(200);
    expect(launch).toHaveBeenCalledTimes(1);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});
it('automatically revokes the owned process when its bootstrap lease expires', async () => {
  jest.useFakeTimers();
  try {
    await operation({ action: 'start' });
    now += 60001;
    jest.advanceTimersByTime(60001);
    await Promise.resolve();
    await Promise.resolve();
    expect(disposeNative).toHaveBeenCalledTimes(1);
  } finally {
    jest.useRealTimers();
  }
});
it('requires a private closed host installation file and rejects request-style additions', () => {
  const file = path.join(root, 'installation.json');
  const config = {
    issuer_public_key: publicKey,
    host_binding: 'physical-host-approved',
    root_directory: root,
    electron_executable: '/private/approved/electron',
    nonce_directory: '/private/approved/nonces',
    approved_build_sha256: 'a'.repeat(64),
    approved_config_sha256: 'b'.repeat(64),
    public_development_config: {
      googleLoginClientId: 'existing-client',
      publicApiOrigin: 'http://127.0.0.1:8787',
    },
  };
  fs.writeFileSync(file, JSON.stringify(config), { mode: 0o600 });
  expect(readHostControllerInstallation(file).host_binding).toBe('physical-host-approved');
  fs.chmodSync(file, 0o644);
  expect(() => readHostControllerInstallation(file)).toThrow('private');
  fs.chmodSync(file, 0o600);
  fs.writeFileSync(file, JSON.stringify({ ...config, command: 'arbitrary' }));
  expect(() => readHostControllerInstallation(file)).toThrow('approved');
});
it('fingerprints the complete approved root and rejects symlinks or changed bytes', () => {
  const entry = path.join(root, 'entry.js');
  const binary = path.join(root, 'electron');
  fs.writeFileSync(entry, 'approved');
  fs.writeFileSync(binary, 'approved binary');
  const before = fingerprintApprovedHostBuild(root, binary);
  fs.writeFileSync(entry, 'changed');
  expect(fingerprintApprovedHostBuild(root, binary)).not.toBe(before);
  fs.symlinkSync(entry, path.join(root, 'foreign-link'));
  expect(() => fingerprintApprovedHostBuild(root, binary)).toThrow('artifact');
});
it('bounds a silent approved child startup and escalates cleanup only for that child', async () => {
  jest.useFakeTimers();
  const child = Object.assign(new EventEmitter(), {
    connected: true,
    kill: jest.fn().mockReturnValue(true),
    send: jest.fn(),
  });
  jest.mocked(fork).mockReturnValue(child as unknown as ReturnType<typeof fork>);
  try {
    fs.mkdirSync(path.join(root, 'native'));
    fs.mkdirSync(path.join(root, 'renderer'));
    for (const relative of [
      'native/local-host-shell-main.js',
      'native/local-host-shell-preload.js',
      'renderer/index.html',
      'electron',
    ])
      fs.writeFileSync(path.join(root, relative), 'fixture artifact');
    const config = {
      googleLoginClientId: 'test.apps.googleusercontent.com',
      publicApiOrigin: 'http://127.0.0.1:8787',
    };
    const launcher = new ApprovedHostControllerLauncher({
      rootDirectory: root,
      electronExecutable: path.join(root, 'electron'),
      approvedBuildSha256: fingerprintApprovedHostBuild(root, path.join(root, 'electron')),
      approvedConfigSha256: crypto
        .createHash('sha256')
        .update(canonicalControllerJson(config))
        .digest('hex'),
      publicDevelopmentConfig: config,
    });
    const result = launcher.start().catch(error => error);
    await jest.advanceTimersByTimeAsync(300000);
    expect(await result).toHaveProperty('message', 'approved_native_child_unavailable');
    expect(child.kill).toHaveBeenNthCalledWith(1, 'SIGTERM');
    await jest.advanceTimersByTimeAsync(5000);
    expect(child.kill).toHaveBeenNthCalledWith(2, 'SIGKILL');
    child.emit('exit', 1);
  } finally {
    child.emit('exit', 1);
    jest.useRealTimers();
  }
});

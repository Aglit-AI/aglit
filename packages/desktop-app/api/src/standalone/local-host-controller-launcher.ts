import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fork, type ChildProcess } from 'node:child_process';
import type { RuntimeApi } from '@aglit-ai/types';
import {
  HostControllerError,
  canonicalControllerJson,
} from './local-host-controller-authorization';
import type {
  HostControllerLauncher,
  HostControllerPendingShell,
  HostControllerReadyShell,
} from './local-host-controller';
import { assertUnmanagedHostShellEnvironment } from './local-host-shell-profile';
import { readNativePhysicalHost } from '../services/user/local-host-hardware';

export interface ApprovedHostControllerBuild {
  /** Host-provisioned canonical 0700 root: native entry/dependencies and shipped renderer. */
  rootDirectory: string;
  /** Host-provisioned Electron binary, included in the approved fingerprint. */
  electronExecutable: string;
  approvedBuildSha256: string;
  approvedConfigSha256: string;
  publicDevelopmentConfig: { googleLoginClientId: string; publicApiOrigin: string };
}
function digestFile(file: string): string {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 256 * 1024 * 1024)
    throw new HostControllerError(503, 'approved_host_artifact_required');
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(file, 'r');
  try {
    const buffer = Buffer.alloc(64 * 1024);
    let length: number;
    while ((length = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0)
      hash.update(buffer.subarray(0, length));
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}
/** Fingerprint all staged bytes, not a caller path or a partial entry-only hash. */
export function fingerprintApprovedHostBuild(root: string, electronExecutable: string): string {
  const stat = fs.lstatSync(root);
  if (
    !path.isAbsolute(root) ||
    !stat.isDirectory() ||
    stat.isSymbolicLink() ||
    fs.realpathSync(root) !== root ||
    (stat.mode & 0o077) !== 0 ||
    (process.getuid && stat.uid !== process.getuid())
  )
    throw new HostControllerError(503, 'private_host_build_required');
  const files: Array<{ file: string; sha256: string }> = [];
  let total = 0;
  let entries = 0;
  const visit = (directory: string, depth = 0) => {
    if (depth > 32) throw new HostControllerError(503, 'host_build_limit_exceeded');
    const names = fs.readdirSync(directory).sort();
    entries += names.length;
    if (entries > 8192) throw new HostControllerError(503, 'host_build_limit_exceeded');
    for (const name of names) {
      const file = path.join(directory, name);
      const child = fs.lstatSync(file);
      if (child.isSymbolicLink())
        throw new HostControllerError(503, 'approved_host_artifact_required');
      if (child.isDirectory()) visit(file, depth + 1);
      else {
        if (files.length >= 4096 || (total += child.size) > 1024 * 1024 * 1024)
          throw new HostControllerError(503, 'host_build_limit_exceeded');
        files.push({ file: path.relative(root, file), sha256: digestFile(file) });
      }
    }
  };
  visit(root);
  if (
    !path.isAbsolute(electronExecutable) ||
    fs.realpathSync(electronExecutable) !== electronExecutable
  )
    throw new HostControllerError(503, 'approved_electron_required');
  return crypto
    .createHash('sha256')
    .update(
      JSON.stringify({
        files,
        electron_sha256: digestFile(electronExecutable),
      })
    )
    .digest('hex');
}
/** No request-supplied launcher, command, environment, OS target or shell fallback. */
export class ApprovedHostControllerLauncher implements HostControllerLauncher {
  private readonly build: ApprovedHostControllerBuild;
  constructor(build: ApprovedHostControllerBuild) {
    this.build = Object.freeze({
      ...build,
      publicDevelopmentConfig: Object.freeze({ ...build.publicDevelopmentConfig }),
    });
  }
  async start(): Promise<HostControllerPendingShell> {
    assertUnmanagedHostShellEnvironment();
    await readNativePhysicalHost();
    assertUnmanagedHostShellEnvironment();
    const build = this.build;
    // Reuse the closed code-owned public development config parser; no credential recovery.
    const {
      parseBootstrapConfiguration,
    } = require('../../../scripts/isolated-host-bootstrap-config.cjs');
    const config = parseBootstrapConfiguration(
      build.publicDevelopmentConfig
    ) as ApprovedHostControllerBuild['publicDevelopmentConfig'];
    const configHash = crypto
      .createHash('sha256')
      .update(canonicalControllerJson(config))
      .digest('hex');
    if (
      configHash !== build.approvedConfigSha256 ||
      fingerprintApprovedHostBuild(build.rootDirectory, build.electronExecutable) !==
        build.approvedBuildSha256
    )
      throw new HostControllerError(403, 'approved_host_build_changed');
    const entry = path.join(build.rootDirectory, 'native/local-host-shell-main.js');
    const preload = path.join(build.rootDirectory, 'native/local-host-shell-preload.js');
    const renderer = path.join(build.rootDirectory, 'renderer');
    for (const file of [entry, preload, path.join(renderer, 'index.html')]) digestFile(file);
    // This private OS child is started only after the controller's signed grant gate.
    // No shell or UI activation/focus command is used.
    const child = fork(
      entry,
      ['--aglit-isolated-local-host-shell', '--aglit-host-controller-child'],
      {
        execPath: build.electronExecutable,
        execArgv: [],
        cwd: build.rootDirectory,
        stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
        env: {
          HOME: os.homedir(),
          TMPDIR: os.tmpdir(),
          PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
          NODE_ENV: 'development',
          GOOGLE_LOGIN_CLIENT_ID: config.googleLoginClientId,
          AGLIT_PUBLIC_API_URL: config.publicApiOrigin,
          AGLIT_ISOLATED_HOST_RENDERER_DIRECTORY: renderer,
          AGLIT_MANAGED_DEVICE: '0',
          AGLIT_MANAGED_RUNTIME: '0',
          AGLIT_LOCAL_GUEST: '0',
          AGLIT_REMOTE_ACCESS_ENABLED: '0',
          AGLIT_REMOTE_TUNNELS_ENABLED: '0',
        },
      }
    );
    return bindApprovedChild(child);
  }
}
function bindApprovedChild(child: ChildProcess): Promise<HostControllerPendingShell> {
  let resolveStart!: (shell: HostControllerPendingShell) => void;
  let rejectStart!: (error: Error) => void;
  const start = new Promise<HostControllerPendingShell>((resolve, reject) => {
    resolveStart = resolve;
    rejectStart = reject;
  });
  let resolveReady!: (shell: HostControllerReadyShell) => void;
  let rejectReady!: (error: Error) => void;
  const ready = new Promise<HostControllerReadyShell>((resolve, reject) => {
    resolveReady = resolve;
    rejectReady = reject;
  });
  void ready.catch(() => undefined);
  let started = false;
  let exited = false;
  let disposed = false;
  const pending = new Map<
    string,
    {
      resolve(value: RuntimeApi.LocalHostShellTargetResult): void;
      reject(error: Error): void;
      timer: NodeJS.Timeout;
    }
  >();
  const fail = () => {
    const error = new HostControllerError(503, 'approved_native_child_unavailable');
    rejectStart(error);
    rejectReady(error);
    for (const item of pending.values()) {
      clearTimeout(item.timer);
      item.reject(error);
    }
    pending.clear();
  };
  const startupTimer = setTimeout(() => {
    void dispose();
  }, 300000);
  startupTimer.unref();
  const dispose = async () => {
    if (disposed) return;
    disposed = true;
    clearTimeout(startupTimer);
    fail();
    if (exited) return;
    await new Promise<void>(resolve => {
      const force = setTimeout(() => {
        child.kill('SIGKILL');
      }, 5000);
      force.unref();
      child.once('exit', () => {
        clearTimeout(force);
        resolve();
      });
      if (!child.kill('SIGTERM')) {
        clearTimeout(force);
        resolve();
      }
    });
  };
  const execute: HostControllerReadyShell['execute'] = request =>
    new Promise((resolve, reject) => {
      if (disposed || exited || !child.connected) {
        reject(new HostControllerError(503, 'native_child_unavailable'));
        return;
      }
      const requestId = crypto.randomUUID();
      const timer = setTimeout(() => {
        pending.delete(requestId);
        reject(new HostControllerError(503, 'native_target_response_timeout'));
      }, 15000);
      timer.unref();
      pending.set(requestId, { resolve, reject, timer });
      child.send({ action: 'target', request_id: requestId, request }, error => {
        if (error) {
          clearTimeout(timer);
          pending.delete(requestId);
          reject(new HostControllerError(503, 'native_child_unavailable'));
        }
      });
    });
  child.on('error', () => {
    fail();
    void dispose();
  });
  child.once('exit', () => {
    exited = true;
    clearTimeout(startupTimer);
    fail();
  });
  child.on('message', input => {
    if (disposed || !input || typeof input !== 'object' || Array.isArray(input)) return;
    const message = input as Record<string, unknown>;
    const keys = Object.keys(message).sort().join(',');
    if (
      message.event === 'consent' &&
      keys === 'consent_url,event' &&
      !started &&
      typeof message.consent_url === 'string'
    ) {
      let consent: URL;
      try {
        consent = new URL(message.consent_url);
      } catch {
        void dispose();
        return;
      }
      if (
        consent.origin !== new URL('https://' + 'accounts.google.com').origin ||
        consent.username ||
        consent.password
      ) {
        void dispose();
        return;
      }
      started = true;
      resolveStart({ consentUrl: message.consent_url, ready, dispose });
    } else if (message.event === 'ready' && keys === 'event,metadata' && started) {
      clearTimeout(startupTimer);
      resolveReady({ metadata: message.metadata as RuntimeApi.LocalHostShellMetadata, execute });
    } else if (
      (message.event === 'target_result' || message.event === 'target_error') &&
      typeof message.request_id === 'string'
    ) {
      const item = pending.get(message.request_id);
      if (!item) return;
      clearTimeout(item.timer);
      pending.delete(message.request_id);
      if (message.event === 'target_result' && keys === 'event,request_id,result')
        item.resolve(message.result as RuntimeApi.LocalHostShellTargetResult);
      else item.reject(new HostControllerError(401, 'native_target_authorization_unavailable'));
    } else {
      void dispose();
    }
  });
  return start;
}

import fs from 'node:fs';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import {
  hostControllerSchemas,
  type HostControllerInstallation,
} from './local-host-controller-contract';
import {
  HostControllerAuthority,
  HostControllerError,
  matchesHostControllerSchema,
} from './local-host-controller-authorization';
import { ApprovedHostControllerLauncher } from './local-host-controller-launcher';
import { LocalHostController, createLocalHostControllerApp } from './local-host-controller';
import { assertUnmanagedHostShellEnvironment } from './local-host-shell-profile';
import { readNativePhysicalHost } from '../services/user/local-host-hardware';

// Build-time fingerprinting uses the same implementation as the live launcher.
export { fingerprintApprovedHostBuild } from './local-host-controller-launcher';
export {
  ProtectedHostControllerIssuer,
  createOSProtectedHostControllerIssuer,
} from './local-host-controller-issuer';
export { HostControllerSessionBridge } from './local-host-controller-session';
export { IsolatedHostSessionCallbackRegistry } from './local-host-controller-registry';

/** Host-local installation input only. Never accepted in the controller HTTP request. */
export function readHostControllerInstallation(file: string): HostControllerInstallation {
  assertUnmanagedHostShellEnvironment();
  const stat = fs.lstatSync(file);
  if (
    !path.isAbsolute(file) ||
    !stat.isFile() ||
    stat.isSymbolicLink() ||
    fs.realpathSync(file) !== file ||
    (stat.mode & 0o077) !== 0 ||
    stat.size > 65536 ||
    (process.getuid && stat.uid !== process.getuid())
  )
    throw new HostControllerError(503, 'private_host_installation_required');
  const input: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!matchesHostControllerSchema(hostControllerSchemas.HostControllerInstallation, input))
    throw new HostControllerError(503, 'approved_host_installation_required');
  return input as HostControllerInstallation;
}
/** Explicit host-owned startup; no managed entry import, install, tunnel or tool registration. */
export async function startApprovedHostController(installationFile: string) {
  const installation = readHostControllerInstallation(installationFile);
  await readNativePhysicalHost();
  assertUnmanagedHostShellEnvironment();
  if (
    path
      .resolve(installation.nonce_directory)
      .startsWith(path.resolve(installation.root_directory) + path.sep) ||
    path.resolve(installation.nonce_directory) === path.resolve(installation.root_directory)
  )
    throw new HostControllerError(503, 'bootstrap_ledger_must_be_outside_approved_build');
  const authority = new HostControllerAuthority({
    issuerPublicKey: installation.issuer_public_key,
    hostBinding: installation.host_binding,
    approvedBuildSha256: installation.approved_build_sha256,
    approvedConfigSha256: installation.approved_config_sha256,
    nonceDirectory: installation.nonce_directory,
  });
  const launcher = new ApprovedHostControllerLauncher({
    rootDirectory: installation.root_directory,
    electronExecutable: installation.electron_executable,
    approvedBuildSha256: installation.approved_build_sha256,
    approvedConfigSha256: installation.approved_config_sha256,
    publicDevelopmentConfig: installation.public_development_config,
  });
  const controller = new LocalHostController(authority, launcher);
  const app = createLocalHostControllerApp(authority, controller);
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  return {
    origin: 'http://127.0.0.1:' + (server.address() as AddressInfo).port,
    dispose: async () => {
      await controller.dispose();
      await new Promise<void>((resolve, reject) =>
        server.close(error => (error ? reject(error) : resolve()))
      );
    },
  };
}

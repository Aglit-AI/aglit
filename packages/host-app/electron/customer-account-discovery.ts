import {isCustomerMacStoreRuntime} from '../../desktop-app/electron/customer-mac-store-runtime';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { app } from 'electron';
import type { CustomerLocalOsPrincipal } from '../../desktop-app/electron/customer-local-os-owner';
import { customerLocalProviders, type CustomerLocalProvider, type CustomerLocalDetection } from '../../host-setup-shared/src/contracts/customer-local-setup-contract';

export type { CustomerLocalProvider } from '../../host-setup-shared/src/contracts/customer-local-setup-contract';
export type CustomerAccountDetection = CustomerLocalDetection;

/** Metadata only. Neither file contents nor keychain passwords are read here. */
export async function detectCustomerAccounts(deps: {
  principal: CustomerLocalOsPrincipal;
  assertLive: (principal: CustomerLocalOsPrincipal) => Promise<unknown>;
  signal: AbortSignal;
}): Promise<CustomerAccountDetection[]> {
  const live = async () => {
    if (deps.signal.aborted) throw new Error('Account discovery cancelled');
    await deps.assertLive(deps.principal);
  };
  await live();
  // MAS never probes host default files or another application's Keychain item.
  // The setup composition separately lists only this app's own protected vault.
  if(isCustomerMacStoreRuntime())return customerLocalProviders.map(provider=>({provider,status:'missing'}));
  const home = fs.realpathSync(app.getPath('home'));
  if (process.platform !== 'darwin' || fs.statSync(home).uid !== process.getuid?.())
    throw new Error('Local account discovery unavailable');
  const file = (provider: CustomerLocalProvider): 'available' | 'missing' | 'unavailable' => {
    const directory = path.join(home, '.' + provider);
    try {
      const dir = fs.lstatSync(directory);
      if (!dir.isDirectory() || dir.isSymbolicLink() || dir.uid !== process.getuid?.() ||
          (dir.mode & 0o022) || fs.realpathSync(directory) !== directory) return 'unavailable';
      const stat = fs.lstatSync(path.join(directory, 'auth.json'));
      return stat.isFile() && !stat.isSymbolicLink() && stat.uid === process.getuid?.() &&
        stat.nlink === 1 && !(stat.mode & 0o077) && stat.size > 0 && stat.size <= 1024 * 1024
        ? 'available' : 'unavailable';
    } catch (error) { return (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : 'unavailable'; }
  };
  const keychain = async () => {
    await live();
    const service = 'Codex Auth';
    const account = 'cli|' + createHash('sha256').update(path.join(home, '.codex')).digest('hex').slice(0, 16);
    return new Promise<'available' | 'missing' | 'unavailable'>((resolve) => {
      // Deliberately omit -w and -g: test this exact item's existence only.
      const child = spawn('/usr/bin/security', ['find-generic-password', '-s', service, '-a', account], {
        env: { HOME: home, PATH: '/usr/bin:/bin', LANG: 'en_US.UTF-8' }, stdio: 'ignore', signal: deps.signal,
      });
      const timeout = setTimeout(() => child.kill('SIGTERM'), 8000);
      const kill = setTimeout(() => child.kill('SIGKILL'), 10000);
      let failed = false;
      child.on('error', () => { failed = true; });
      child.once('close', code => {
        clearTimeout(timeout); clearTimeout(kill);
        resolve(failed || deps.signal.aborted ? 'unavailable' : code === 0 ? 'available' : code === 44 ? 'missing' : 'unavailable');
      });
    });
  };
  const result: CustomerAccountDetection[] = [];
  for (const provider of customerLocalProviders) {
    await live();
    const fileStatus = file(provider);
    // Match import precedence. Never silently skip an unsafe existing Codex file.
    if (fileStatus === 'missing') {
      const status = await keychain();
      if (status !== 'missing') { result.push({ provider, status, ...(status === 'available' ? { source: 'default-keychain' as const } : {}) }); continue; }
    }
    result.push({ provider, status: fileStatus, ...(fileStatus === 'available' ? { source: 'default-file' as const } : {}) });
  }
  await live();
  return result;
}

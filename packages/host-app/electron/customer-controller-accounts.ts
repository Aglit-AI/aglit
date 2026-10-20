import fs from 'node:fs';
import path from 'node:path';
import { app, safeStorage } from 'electron';
import { PROVIDER_MODELS } from '@aglit-ai/types';
import { LocalAccountVault, type LocalAccountProvider } from '../../host-setup-shared/src/native/local-account-vault';
import { LocalAccountKeyStore } from './local-account-key-store';
import { importExistingCustomerCodex, loginCustomerCodex } from './customer-codex-login';
import { resolveCustomerCodexLoginCommand } from './customer-codex-command';
import type { CustomerLocalOsPrincipal } from './customer-local-os-owner';
import { customerLocalProviders, type CustomerLocalProvider } from '../../host-setup-shared/src/contracts/customer-local-setup-contract';

/** Local OS-owned import only. No OAuth router, account claim or host model process. */
export function mountCustomerControllerAccounts(assertRuntime: () => void) {
  let vault: LocalAccountVault | undefined, key: Buffer | undefined, closed = false, pending = false;
  const ensure = () => {
    assertRuntime();
    if (closed || !app.isReady() || process.platform !== 'darwin') throw new Error('Protected account import unavailable');
    if (vault) return vault;
    const root = path.join(app.getPath('userData'), 'protected-local-accounts');
    let fresh = false;
    try { fs.mkdirSync(root, { mode: 0o700 }); fresh = true; } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
    const store = new LocalAccountKeyStore(root, safeStorage);
    try {
      key = fresh ? store.create() : store.load();
      vault = new LocalAccountVault(path.join(root, 'accounts'), key, {
        codex: PROVIDER_MODELS.codex.map(v => v.id), claude: PROVIDER_MODELS.claude.map(v => v.id),
        grok: PROVIDER_MODELS.grok.map(v => v.id), gemini: PROVIDER_MODELS.gemini.map(v => v.id),
      });
      return vault;
    } catch { key?.fill(0); key = undefined; throw new Error('Original protected account vault required'); }
  };
  return {
    list: (ownerId: string) => ensure().list(ownerId),
    listExisting: (ownerId: string) => fs.existsSync(path.join(app.getPath('userData'), 'protected-local-accounts'))
      ? ensure().list(ownerId) : [],
    credential: (ownerId: string, accountId: string, provider: LocalAccountProvider = 'codex') => ensure().credential(ownerId, accountId, provider),
    async enrollLocalProvider(principal: CustomerLocalOsPrincipal, provider: CustomerLocalProvider, signal: AbortSignal,
      assertScope: (owner: CustomerLocalOsPrincipal) => Promise<unknown>) {
      const owner = Object.freeze({ ...principal });
      const live = async () => {
        assertRuntime();
        if (closed || signal.aborted || owner.kind !== 'customer-local-os-v1' || owner.uid !== process.getuid?.()) throw new Error('Account import revoked');
        await assertScope(owner);
      };
      await live();
      if (!customerLocalProviders.includes(provider) || pending) throw new Error('Account import unavailable');
      const accounts = ensure(), previous = accounts.list(owner.installationId).find(v => v.provider === provider);
      if (previous) { await live(); return previous; }
      pending = true; let credential: Buffer | undefined;
      try {
        const input = { home: app.getPath('home'), assertOwner: live, signal };
        credential = await importExistingCustomerCodex(input);
        await live(); return accounts.enroll(owner.installationId, provider, credential);
      } finally { pending = false; credential?.fill(0); }
    },
    /** Called only after the native setup dialog explicitly approves sign-in. */
    async signInCodex(principal: CustomerLocalOsPrincipal, signal: AbortSignal,
      assertScope: (owner: CustomerLocalOsPrincipal) => Promise<unknown>) {
      const owner = Object.freeze({ ...principal });
      const live = async () => {
        assertRuntime();
        if (closed || signal.aborted || owner.kind !== 'customer-local-os-v1' || owner.uid !== process.getuid?.()) throw new Error('Codex sign-in cancelled');
        await assertScope(owner);
      };
      await live();
      if (pending) throw new Error('Account import unavailable');
      pending = true; let credential: Buffer | undefined;
      try {
        const accounts = ensure();
        const previous = accounts.list(owner.installationId).find(account => account.provider === 'codex');
        const command = await resolveCustomerCodexLoginCommand(app.getPath('home'), live, signal);
        credential = await loginCustomerCodex({ root: app.getPath('userData'), command, assertOwner: live, signal });
        await live();
        if (previous) {
          accounts.rotate(owner.installationId, previous.id, 'codex', credential);
          await live();
          return previous;
        }
        return accounts.enroll(owner.installationId, 'codex', credential);
      } finally { pending = false; credential?.fill(0); }
    },
    dispose() { closed = true; key?.fill(0); key = undefined; vault = undefined; },
  };
}

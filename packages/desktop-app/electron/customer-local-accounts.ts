import fs from 'node:fs';
import path from 'node:path';
import { app, safeStorage } from 'electron';
import { PROVIDER_MODELS } from '@aglit-ai/types';
import { LocalAccountVault } from '../../host-setup-shared/src/native/local-account-vault';
import type { FileStorageManager } from '../api/src/services/core/file-storage-manager';
import { createLocalModelAccountsRouter, LocalProviderLoginOwnershipError, publicLocalModelAccountReference } from '../api/src/routers/local-model-accounts-router';
import { LocalAccountKeyStore } from './local-account-key-store';
import { LocalProviderLoginCustody } from './local-provider-login-custody';
import { loginCustomerCodex, importExistingCustomerCodex, importExistingCustomerGrok, importExistingCustomerGemini, importExistingCustomerClaude, normalizeCustomerGeminiCredential, type CustomerCodexCommand } from './customer-codex-login';
import { readCustomerHostOwner } from '../api/src/services/user/customer-host-owner';
import type { CustomerHostPrincipal } from '../api/src/services/user/customer-host-session-service';
import type { CustomerLocalOsPrincipal } from './customer-local-os-owner';
import type { CustomerLocalProvider } from './customer-account-discovery';

/** Customer main-process composition. HTTP callers never receive keys or login completion. */
export function mountCustomerLocalAccounts(storageManager: FileStorageManager, assertRuntime: () => void) {
  let vault: LocalAccountVault | undefined;
  let logins: LocalProviderLoginCustody | undefined;
  let key: Buffer | undefined;
  let closed = false;
  let activeLogin: AbortController | undefined;
  const ensure = () => {
    assertRuntime();
    if (closed || !app.isReady()) throw new Error('Protected customer accounts unavailable');
    if (vault && logins) return { vault, logins };
    const root = path.join(app.getPath('userData'), 'protected-local-accounts');
    const keyStore = new LocalAccountKeyStore(root, safeStorage);
    let fresh = false;
    try {
      // Creating this exact directory is the first-run creation decision. An existing
      // directory must already have its original key; never regenerate a lost key.
      try { fs.mkdirSync(root, { mode: 0o700 }); fresh = true; }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
      key = fresh ? keyStore.create() : keyStore.load();
      const nextVault = new LocalAccountVault(path.join(root, 'accounts'), key, {
        codex: PROVIDER_MODELS.codex.map(model => model.id),
        grok: PROVIDER_MODELS.grok.map(model => model.id),
        gemini: PROVIDER_MODELS.gemini.map(model => model.id),
        claude: PROVIDER_MODELS.claude.map(model => model.id),
      });
      const nextLogins = new LocalProviderLoginCustody(keyStore, LocalProviderLoginOwnershipError);
      vault = nextVault;
      logins = nextLogins;
      return { vault, logins };
    } catch {
      key?.fill(0);
      key = undefined;
      throw new Error('Protected customer accounts unavailable');
    }
  };
  const router = createLocalModelAccountsRouter({
    storageManager,
    vault: {
      list: ownerId => ensure().vault.list(ownerId),
      enroll: (ownerId, provider, credential) => ensure().vault.enroll(ownerId, provider, credential),
    },
    logins: { consume: (ownerId, provider, loginSessionId) => ensure().logins.consume(ownerId, provider, loginSessionId) },
  });
  return {
    router,
    list: (ownerId: string) => ensure().vault.list(ownerId).map(publicLocalModelAccountReference),
    // Native inference composition only. Never mount these adapters on IPC or HTTP.
    credential: (ownerId: string, accountId: string, provider: 'codex' | 'grok' | 'gemini' | 'claude' = 'codex') => ensure().vault.credential(ownerId, accountId, provider),
    rotateCredential: (ownerId: string, accountId: string, credential: Buffer, provider: 'codex' | 'grok' | 'gemini' = 'codex') => {
      if (provider !== 'gemini') return ensure().vault.rotate(ownerId, accountId, provider, credential);
      const normalized = normalizeCustomerGeminiCredential(credential);
      try { ensure().vault.rotate(ownerId, accountId, provider, normalized); }
      finally { normalized.fill(0); }
    },
    // Native first-party setup only. An installation UUID partitions this local
    // vault; it never authenticates a backend user or remotely accessible account.
    enrollLocalProvider: async (principal: CustomerLocalOsPrincipal, provider: CustomerLocalProvider,
      signal: AbortSignal, assertLive: (principal: CustomerLocalOsPrincipal) => Promise<unknown>) => {
      const owner = Object.freeze({ ...principal });
      const assertOwner = async () => {
        assertRuntime();
        if (closed || signal.aborted || owner.kind !== 'customer-local-os-v1' ||
            owner.uid !== process.getuid?.() || !/^[0-9a-f-]{36}$/.test(owner.installationId))
          throw new Error('Local account import unavailable');
        return assertLive(owner);
      };
      await assertOwner();
      if (!['codex', 'claude', 'grok', 'gemini'].includes(provider)) throw new Error('Local provider unavailable');
      const protectedAccounts = ensure();
      if (activeLogin) throw new Error('A provider login is already running');
      const existing = protectedAccounts.vault.list(owner.installationId).find(account => account.provider === provider);
      if (existing) { await assertOwner(); return publicLocalModelAccountReference(existing); }
      const controller = new AbortController(); activeLogin = controller;
      const abort = () => controller.abort();
      signal.addEventListener('abort', abort, { once: true }); if (signal.aborted) abort();
      const live = async () => {
        if (controller.signal.aborted) throw new Error('Local account import cancelled');
        return assertOwner();
      };
      let credential: Buffer | undefined;
      const login = protectedAccounts.logins.begin(owner.installationId, provider);
      try {
        const input = { home: app.getPath('home'), assertOwner: live, signal: controller.signal };
        credential = provider === 'codex' ? await importExistingCustomerCodex(input)
          : provider === 'claude' ? await importExistingCustomerClaude(input)
          : provider === 'grok' ? await importExistingCustomerGrok(input)
          : await importExistingCustomerGemini(input);
        await live(); login.complete(credential);
        credential = await protectedAccounts.logins.consume(owner.installationId, provider, login.loginSessionId);
        await live();
        return publicLocalModelAccountReference(protectedAccounts.vault.enroll(owner.installationId, provider, credential));
      } catch { throw new Error('Local provider import unavailable or cancelled'); }
      finally {
        credential?.fill(0); login.cancel(); signal.removeEventListener('abort', abort);
        if (activeLogin === controller) activeLogin = undefined;
      }
    },
    // Main-process caller must authenticate its owned first-party setup window and
    // resolve this principal from OAuth storage; renderer-supplied principals are forbidden.
    enrollProvider: async (principal: CustomerHostPrincipal, command: CustomerCodexCommand, signal: AbortSignal, assertSetupWindow: () => Promise<void>,
      source: 'new-login' | 'existing-login' = 'new-login', provider: 'codex' | 'grok' | 'gemini' | 'claude' = 'codex') => {
      if (provider !== 'codex' && source !== 'existing-login') throw new Error('Import your existing provider login');
      const owner = Object.freeze({ ...principal });
      const assertOwner = async () => {
        assertRuntime();
        if (closed || signal.aborted) throw new Error('Provider login cancelled');
        await assertSetupWindow();
        return readCustomerHostOwner(storageManager, owner);
      };
      await assertOwner();
      const protectedAccounts = ensure();
      if (activeLogin) throw new Error('A provider login is already running');
      const login = protectedAccounts.logins.begin(owner.ownerId, provider);
      const controller = new AbortController();
      activeLogin = controller;
      const abort = () => controller.abort();
      signal.addEventListener('abort', abort, { once: true });
      if (signal.aborted) abort();
      let credential: Buffer | undefined;
      try {
        credential = provider === 'claude' ? await importExistingCustomerClaude({
          home: app.getPath('home'), assertOwner, signal: controller.signal,
        }) : provider === 'grok' ? await importExistingCustomerGrok({
          home: app.getPath('home'), assertOwner, signal: controller.signal,
        }) : provider === 'gemini' ? await importExistingCustomerGemini({
          home: app.getPath('home'), assertOwner, signal: controller.signal,
        }) : source === 'existing-login' ? await importExistingCustomerCodex({
          home: app.getPath('home'), assertOwner, signal: controller.signal,
        }) : await loginCustomerCodex({
          root: path.join(app.getPath('userData'), 'protected-local-accounts'),
          command, assertOwner, signal: controller.signal,
        });
        await assertOwner();
        login.complete(credential);
        credential = await protectedAccounts.logins.consume(owner.ownerId, provider, login.loginSessionId);
        await assertOwner();
        if (controller.signal.aborted) throw new Error('Provider login cancelled');
        return publicLocalModelAccountReference(protectedAccounts.vault.enroll(owner.ownerId, provider, credential));
      } catch {
        throw new Error('Provider login unavailable or cancelled');
      } finally {
        credential?.fill(0);
        login.cancel();
        signal.removeEventListener('abort', abort);
        if (activeLogin === controller) activeLogin = undefined;
      }
    },
    dispose: () => {
      closed = true;
      activeLogin?.abort();
      logins?.dispose();
      key?.fill(0);
      key = undefined;
      vault = undefined;
      logins = undefined;
    },
  };
}

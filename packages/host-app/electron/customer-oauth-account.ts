import fs from 'node:fs';
import {isCustomerMacStoreRuntime} from '../../desktop-app/electron/customer-mac-store-runtime';
import {projectCustomerCodexOAuthCredential} from './customer-codex-oauth-projection';
import {OAuthProxyCredentialProjectionError} from '../../model-proxy-service/src/oauth-proxy-library';
import type { LocalAccountVault } from '../../host-setup-shared/src/native/local-account-vault';
import { customerOAuthProviders, customerOAuthUnsupportedProviders, customerOAuthDeviceOnlyProviders, type CustomerOAuthProvider } from '../../host-setup-shared/src/contracts/customer-oauth-account';

/** Native composition: callers supply verified OS ownership and the protected
 * vault. Only the allowlisted OAuth URL is passed to the browser. */
type OAuthAccountDependencies = {
  provider: CustomerOAuthProvider|'codex'; mode: 'connect' | 'refresh'; ownerId: string;
  vault: LocalAccountVault; executable: string; profileRoot: string; signal: AbortSignal;
  assertOwner(): Promise<unknown>;
  assertCredentialOwner?(): Promise<unknown>;
  openOAuthUrl(url: string): Promise<void>;
  registerCodeCompletion?(complete:(code:string)=>Promise<void>):()=>void;
  oauthWindow?(): import('electron').BrowserWindow | null;
  macPublisherRequirement?: string;
};
export async function customerOAuthAccount(deps:OAuthAccountDependencies & {provider:CustomerOAuthProvider}) {
  if(!customerOAuthProviders.includes(deps.provider))throw new Error('OAuth provider unavailable');return runOAuthAccount(deps);
}
/** Only immutable native MAS composition supplies the separate Codex route. */
export function customerMacStoreCodexOAuthAccount(deps:Omit<OAuthAccountDependencies,'provider'>) {
  if(!isCustomerMacStoreRuntime())throw new Error('App Store Codex OAuth unavailable');return runOAuthAccount({...deps,provider:'codex'});
}
async function runOAuthAccount(deps:OAuthAccountDependencies) {
  if (!(deps.provider==='codex'&&isCustomerMacStoreRuntime()||customerOAuthProviders.some(provider=>provider===deps.provider)) || !['connect', 'refresh'].includes(deps.mode))
    throw new Error('OAuth provider unavailable');
  await deps.assertOwner(); deps.signal.throwIfAborted();
  const { startOAuthProxyLibrary } = await import('../../model-proxy-service/src/oauth-proxy-library.js');
  const matches = deps.vault.list(deps.ownerId).filter(account => account.provider === deps.provider);
  if (matches.length > 1) throw new Error('Choose a single protected provider account');
  let account = matches[0];
  if (customerOAuthUnsupportedProviders.some(provider => provider === deps.provider)) {
    if (account) account = deps.vault.updateOAuthLibraryModels(deps.ownerId, account.id, deps.provider, []);
    return { provider: deps.provider, status: 'unavailable' as const, models: [], issue: 'provider-not-supported' as const,
      ...(account ? { accountId: account.id } : {}) };
  }
  if (customerOAuthDeviceOnlyProviders.some(provider => provider === deps.provider) && (deps.mode === 'connect' || !account))
    return { provider: deps.provider, status: 'unavailable' as const, models: [], issue: 'provider-not-supported' as const,
      ...(account ? { accountId: account.id } : {}) };
  // Reconnecting replaces the provider account through a fresh OAuth flow.
  // Refreshing restores only the existing protected library credential.
  const credential = deps.mode === 'refresh' && account
    ? deps.vault.credential(deps.ownerId, account.id, deps.provider) : undefined;
  let replaced = false;
  let unregisterCodeCompletion:(()=>void)|undefined;
  let library: Awaited<ReturnType<typeof startOAuthProxyLibrary>> | undefined;
  const validateCodexCredential = (bytes: Buffer) => {
    try { const projected = projectCustomerCodexOAuthCredential(bytes); projected.fill(0); }
    catch { throw new OAuthProxyCredentialProjectionError(); }
  };
  try {
    if(deps.provider==='codex'&&credential)validateCodexCredential(credential);
    // A failed refresh must not leave the last catalog selectable as if the
    // account had just been checked successfully.
    if (deps.mode === 'refresh' && account)
      account = deps.vault.updateOAuthLibraryModels(deps.ownerId, account.id, deps.provider, []);
    fs.mkdirSync(deps.profileRoot, { mode: 0o700, recursive: true });
    library = await startOAuthProxyLibrary({ ...deps, credential,
      async persistCredential(bytes) {
        await (deps.assertCredentialOwner ?? deps.assertOwner)();
        if(deps.provider==='codex')validateCodexCredential(bytes);
        if (account) {
          deps.vault.rotate(deps.ownerId, account.id, deps.provider, bytes);
          if (deps.mode === 'connect' && !replaced)
            account = deps.vault.updateOAuthLibraryModels(deps.ownerId, account.id, deps.provider, []);
        }
        else account = deps.vault.enrollOAuthLibrary(deps.ownerId, deps.provider, bytes, []);
        replaced = true;
      },
    });
    if (deps.provider === 'codex' && deps.mode === 'refresh' && credential)
      await library.refreshCredential();
    if (deps.mode === 'connect') {
      const login = deps.provider === 'muse' ? await library.beginDeviceLogin() : await library.beginLogin();
      if(deps.provider==='grok')unregisterCodeCompletion=deps.registerCodeCompletion?.(code=>library!.completeLoginCode(code));
      await deps.assertOwner(); deps.signal.throwIfAborted();
      const deadline = Date.now() + ('expiresIn' in login ? login.expiresIn * 1000 : 10 * 60 * 1000);
      // Meta normally returns a complete browser URL. Its fallback verification
      // page needs the transient user code; do not persist it or invent a URL.
      if ('userCode' in login && ![...new URL(login.url).searchParams.values()].includes(login.userCode)) {
        const { dialog } = await import('electron');
        await deps.assertOwner(); deps.signal.throwIfAborted();
        const parent = deps.oauthWindow?.();
        if (!parent || parent.isDestroyed()) throw new Error('Original provider sign-in window unavailable');
        const choice = await dialog.showMessageBox(parent, { type: 'info', title: 'Sign in with Muse',
          signal: AbortSignal.any([deps.signal, AbortSignal.timeout(Math.max(1, deadline - Date.now()))]),
          message: 'Enter this code on the Muse sign-in page', detail: login.userCode,
          buttons: ['Continue', 'Cancel'], defaultId: 0, cancelId: 1 });
        await deps.assertOwner(); deps.signal.throwIfAborted();
        if (choice.response !== 0) throw new Error('Provider sign-in cancelled');
      }
      if (Date.now() >= deadline) throw new Error('Provider sign-in did not complete');
      await deps.openOAuthUrl(login.url);
      for (;;) {
        await deps.assertOwner(); deps.signal.throwIfAborted();
        const status = await library.loginStatus();
        if (status === 'connected') break;
        if (status === 'failed' || Date.now() >= deadline) throw new Error('Provider sign-in did not complete');
        await new Promise<void>((resolve, reject) => {
          const abort = () => { clearTimeout(timer); reject(new Error('Provider sign-in cancelled')); };
          const timer = setTimeout(() => { deps.signal.removeEventListener('abort', abort); resolve(); }, 1000);
          deps.signal.addEventListener('abort', abort, { once: true });
          if (deps.signal.aborted) abort();
        });
      }
    }
    const view = await library.models();
    await deps.assertOwner(); deps.signal.throwIfAborted();
    if (account) account = deps.vault.updateOAuthLibraryModels(deps.ownerId, account.id, deps.provider,
      view.status === 'connected' ? view.models.map(model => model.id) : []);
    return { ...view, provider: deps.provider, ...(account ? { accountId: account.id } : {}) };
  } catch (error) {
    if (deps.provider === 'codex' && deps.mode === 'connect') throw new Error(deps.signal.aborted || error instanceof Error && error.message === 'Provider sign-in cancelled'
      ? 'Provider sign-in cancelled' : 'Provider sign-in did not complete');
    throw error;
  } finally {
    unregisterCodeCompletion?.();
    credential?.fill(0);
    await library?.close();
  }
}

import {isCustomerMacStoreRuntime} from '../../desktop-app/electron/customer-mac-store-runtime';
import { readCodexAccountModels, CodexAccountCatalogError } from '../../model-proxy-service/src/codex-account-models';
import { OAuthProxyLibraryError, OAuthProxyCredentialProjectionError } from '../../model-proxy-service/src/oauth-proxy-library';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { app, safeStorage, shell } from 'electron';
import { PROVIDER_MODELS } from '@aglit-ai/types';
import { LocalAccountVault, type LocalAccountProvider } from '../../host-setup-shared/src/native/local-account-vault';
import { LocalAccountKeyStore, ProtectedLocalAccountStorageError, protectedLocalAccountStoragePhases } from './local-account-key-store';
import { loginCustomerCodex } from './customer-codex-login';
import { resolveCustomerCodexLoginCommand } from './customer-codex-command';
import { createCustomerLocalOsOwner, sameLocalOsIdentity, type CustomerLocalOsPrincipal } from '../../desktop-app/electron/customer-local-os-owner';
import { customerOAuthAccount,customerMacStoreCodexOAuthAccount } from './customer-oauth-account';
import {projectCustomerCodexOAuthCredential} from './customer-codex-oauth-projection';
import type { CustomerOAuthProvider } from '../../host-setup-shared/src/contracts/customer-oauth-account';

/** Account access is bound to the original local OS principal. */
export function mountCustomerControllerAccounts(assertRuntime: () => void, options: { oauthLibraryPath?: string; profile?: string; oauthWindow?(): import('electron').BrowserWindow | null; /** Native composition may retain its existing protected vault owner. */ borrowedVault?(): LocalAccountVault } = {}) {
  // Source-held context selection; a renderer never supplies this profile.
  const profile = options.profile ?? app.getPath('userData');
  if (!path.isAbsolute(profile) || path.resolve(profile) !== profile) throw new Error('Original absolute account profile required');
  const credentialPrincipal = createCustomerLocalOsOwner(profile, assertRuntime);
  let vault: LocalAccountVault | undefined, key: Buffer | undefined, closed = false, disposing = false, pending = false;
  let pendingCredentialOperation: Promise<unknown> | undefined, disposal: Promise<void> | undefined;
  const ensure = () => {
    assertRuntime();
    if (closed || disposing || !app.isReady() || process.platform !== 'darwin') throw new Error('Protected account import unavailable');
    if (vault) return vault;
    if (options.borrowedVault) { vault = options.borrowedVault(); return vault; }
    const root = path.join(profile, 'protected-local-accounts');
    const store = new LocalAccountKeyStore(root, safeStorage);
    try {
      key = store.initialize();
      vault = new LocalAccountVault(path.join(root, 'accounts'), key, {
        codex: PROVIDER_MODELS.codex.map(v => v.id), claude: PROVIDER_MODELS.claude.map(v => v.id),
        grok: PROVIDER_MODELS.grok.map(v => v.id),
      });
      return vault;
    } catch (error) {
      const phase = error instanceof ProtectedLocalAccountStorageError && protectedLocalAccountStoragePhases.includes(error.phase) ? error.phase : 'unknown';
      try { console.error(JSON.stringify({kind:'aglit-protected-account-vault-failed-v1',phase})); } catch { /* Diagnostics cannot change custody or renderer errors. */ }
      key?.fill(0); key = undefined; throw new Error('Original protected account vault required');
    }
  };
  const credentialOwner = (owner: CustomerLocalOsPrincipal) => async () => {
    // UI cancellation cannot revoke custody of an already rotated credential.
    // Only the original native profile/hardware identity may seal that result.
    assertRuntime();
    if (closed || owner.kind !== 'customer-local-os-v1' || owner.uid !== process.getuid?.() ||
        !sameLocalOsIdentity(owner, await credentialPrincipal())) throw Error('Account credential custody revoked');
  };
  const trackCredentialOperation = <T>(operation: Promise<T>): Promise<T> => {
    pendingCredentialOperation = operation;
    return operation.finally(() => { if (pendingCredentialOperation === operation) pendingCredentialOperation = undefined; });
  };
  const codexOAuth = (owner:CustomerLocalOsPrincipal,mode:'connect'|'refresh',signal:AbortSignal,live:()=>Promise<unknown>) => {
    const operation = customerMacStoreCodexOAuthAccount({mode,ownerId:owner.installationId,vault:ensure(),signal,
      executable:options.oauthLibraryPath??path.join(process.resourcesPath,'cli-proxy-api','cli-proxy-api'),
      profileRoot:path.join(profile,'protected-local-accounts','oauth-profiles'),assertOwner:live,
      assertCredentialOwner: credentialOwner(owner),
      async openOAuthUrl(url){
        if(mode!=='connect')throw Error('Aglit ChatGPT login could not be refreshed');
        await live();await shell.openExternal(url);
      }});
    return trackCredentialOperation(operation);
  };
  return {
    list: (ownerId: string) => ensure().list(ownerId),
    listExisting: (ownerId: string) => fs.existsSync(path.join(profile, 'protected-local-accounts'))
      ? ensure().list(ownerId) : [],
    credential(ownerId: string, accountId: string, provider: LocalAccountProvider = 'codex') {
      const bytes=ensure().credential(ownerId,accountId,provider);
      if(!isCustomerMacStoreRuntime()||provider!=='codex')return bytes;
      try{return projectCustomerCodexOAuthCredential(bytes)}finally{bytes.fill(0)}
    },
    async codexModels(principal: CustomerLocalOsPrincipal, signal: AbortSignal, assertScope: (owner: CustomerLocalOsPrincipal) => Promise<unknown>) {
      const failed = (stage: 'oauth-helper' | 'credential-projection' | 'model-catalog', error: unknown) => {
        const reason = signal.aborted ? 'cancelled' : error instanceof OAuthProxyLibraryError || error instanceof CodexAccountCatalogError ? error.reason : 'unavailable';
        const status = error instanceof OAuthProxyLibraryError || error instanceof CodexAccountCatalogError ? error.httpStatus : undefined;
        const value = JSON.stringify({kind:'aglit-provider-refresh-failed-v1',provider:'codex',stage,reason,
          ...(stage==='oauth-helper'?{phase:error instanceof OAuthProxyLibraryError?error.phase??'start':'start'}:{}),
          ...(error instanceof OAuthProxyLibraryError&&error.nativeExit?{nativeExit:error.nativeExit}:{}),
          ...(typeof status==='number'&&Number.isSafeInteger(status)&&status>=100&&status<=599?{httpStatus:status}: {})});
        // Closed diagnostic fields only: no credential, URL, provider body,
        // account identifier or arbitrary Error text crosses this boundary.
        try {
          const st=fs.lstatSync(profile);
          if(st.isDirectory()&&!st.isSymbolicLink()&&st.uid===process.getuid?.()&&fs.realpathSync(profile)===profile)
            fs.writeFileSync(path.join(profile,'provider-refresh-failure-'+randomUUID()+'.json'),value,{flag:'wx',mode:0o600});
        } catch { /* Diagnostic failure never changes the account operation. */ }
        return new Error(signal.aborted?'Codex sign-in cancelled':'Aglit ChatGPT login could not be refreshed');
      };
      const live = async () => {
        assertRuntime(); signal.throwIfAborted();
        if (closed || principal.uid !== process.getuid?.()) throw new Error('Account access revoked');
        await assertScope(principal);
      };
      await live();
      const account = this.listExisting(principal.installationId).find(value => value.provider === 'codex');
      if(!account)throw Error('Connect OpenAI before choosing a model');
      if(isCustomerMacStoreRuntime()){
        if(pending)throw Error('Another provider connection is in progress');pending=true;
        try{await codexOAuth(principal,'refresh',signal,live)}catch(error){throw failed(error instanceof OAuthProxyCredentialProjectionError?'credential-projection':'oauth-helper',error)}finally{pending=false}
      }
      let credential:Buffer|undefined;
      try { credential = this.credential(principal.installationId, account.id, 'codex'); }
      catch(error){if(isCustomerMacStoreRuntime())throw failed('credential-projection',error);throw error;}
      try {
        const view=await readCodexAccountModels(credential,signal,live);
        if(isCustomerMacStoreRuntime()&&account){await live();ensure().updateOAuthLibraryModels(principal.installationId,account.id,'codex',view.status==='connected'?view.models.map(value=>value.id):[]);return {...view,accountId:account.id}}
        return view;
      } catch(error) {
        if(isCustomerMacStoreRuntime()&&account){await live();ensure().updateOAuthLibraryModels(principal.installationId,account.id,'codex',[]);throw failed('model-catalog',error)}
        throw error;
      } finally { credential?.fill(0); }
    },
    async oauthAccount(principal: CustomerLocalOsPrincipal, provider: CustomerOAuthProvider,
      mode: 'connect' | 'refresh', signal: AbortSignal,
      assertScope: (owner: CustomerLocalOsPrincipal) => Promise<unknown>) {
      const owner = Object.freeze({ ...principal });
      const live = async () => {
        assertRuntime();
        if (closed || signal.aborted || owner.kind !== 'customer-local-os-v1' || owner.uid !== process.getuid?.())
          throw new Error('Provider connection cancelled');
        await assertScope(owner);
      };
      await live();
      if (pending) throw new Error('Another provider connection is in progress');
      pending = true;
      try {
        return await trackCredentialOperation(customerOAuthAccount({ provider, mode, ownerId: owner.installationId, vault: ensure(), signal,
          executable: options.oauthLibraryPath ?? path.join(process.resourcesPath, 'cli-proxy-api', 'cli-proxy-api'),
          profileRoot: path.join(profile, 'protected-local-accounts', 'oauth-profiles'),
          assertOwner: live, assertCredentialOwner: credentialOwner(owner), oauthWindow: options.oauthWindow,
          async openOAuthUrl(url) {
            await live(); await shell.openExternal(url);
          },
        }));
      } finally { pending = false; }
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
      if(isCustomerMacStoreRuntime()){
        if(pending)throw Error('Another provider connection is in progress');pending=true;
        try{await codexOAuth(owner,'connect',signal,live);await live();const account=ensure().list(owner.installationId).find(value=>value.provider==='codex');if(!account)throw Error('Complete OpenAI sign-in before continuing');return account}
        finally{pending=false}
      }
      if (pending) throw new Error('Account import unavailable');
      pending = true; let credential: Buffer | undefined;
      try {
        const accounts = ensure();
        const previous = accounts.list(owner.installationId).find(account => account.provider === 'codex');
        const command = await resolveCustomerCodexLoginCommand(app.getPath('home'), live, signal);
        credential = await loginCustomerCodex({ root: profile, command, assertOwner: live, signal });
        await live();
        if (previous) {
          accounts.rotate(owner.installationId, previous.id, 'codex', credential);
          await live();
          return previous;
        }
        return accounts.enroll(owner.installationId, 'codex', credential);
      } finally { pending = false; credential?.fill(0); }
    },
    dispose() {
      return disposal ??= (async()=>{
        disposing=true;
        try { await pendingCredentialOperation?.catch(()=>undefined); }
        finally { closed=true; key?.fill(0); key=undefined; vault=undefined; }
      })();
    },
  };
}

import {isCustomerMacStoreRuntime} from './customer-mac-store-runtime';
import { readCodexAccountModels } from '../../model-proxy-service/src/codex-account-models';
import fs from 'node:fs';
import path from 'node:path';
import {userInfo} from 'node:os';
import { app, dialog, safeStorage, shell,type BrowserWindow } from 'electron';
import { PROVIDER_MODELS } from '@aglit-ai/types';
import { LocalAccountVault, type LocalAccountProvider,type LocalAccountReference } from '../../host-setup-shared/src/native/local-account-vault';
import { LocalAccountKeyStore } from './local-account-key-store';
import { importExistingCustomerCodex, loginCustomerCodex } from './customer-codex-login';
import { resolveCustomerCodexLoginCommand } from './customer-codex-command';
import type { CustomerLocalOsPrincipal } from './customer-local-os-owner';
import { customerMacLocalProviders, type CustomerLocalProvider } from '../../host-setup-shared/src/contracts/customer-local-setup-contract';
import { customerOAuthAccount,customerMacStoreCodexOAuthAccount } from './customer-oauth-account';
import {projectCustomerCodexOAuthCredential} from './customer-codex-oauth-projection';
import {customerExistingCodexFile,customerCodexImportCancelled,importApprovedCustomerCodexFile} from './customer-codex-existing-import';
import type { CustomerOAuthProvider } from '../../host-setup-shared/src/contracts/customer-oauth-account';

/** Account access is bound to the original local OS principal. */
export function mountCustomerControllerAccounts(assertRuntime: () => void, options: { oauthLibraryPath?: string; profile?: string } = {}) {
  // Source-held context selection; a renderer never supplies this profile.
  const profile = options.profile ?? app.getPath('userData');
  if (!path.isAbsolute(profile) || path.resolve(profile) !== profile) throw new Error('Original absolute account profile required');
  let vault: LocalAccountVault | undefined, key: Buffer | undefined, closed = false, pending = false;
  const ensure = () => {
    assertRuntime();
    if (closed || !app.isReady() || process.platform !== 'darwin') throw new Error('Protected account import unavailable');
    if (vault) return vault;
    const root = path.join(profile, 'protected-local-accounts');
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
  const codexOAuth = (owner:CustomerLocalOsPrincipal,mode:'connect'|'refresh',signal:AbortSignal,live:()=>Promise<unknown>) =>
    customerMacStoreCodexOAuthAccount({mode,ownerId:owner.installationId,vault:ensure(),signal,
      executable:options.oauthLibraryPath??path.join(process.resourcesPath,'cli-proxy-api','cli-proxy-api'),
      profileRoot:path.join(profile,'protected-local-accounts','oauth-profiles'),assertOwner:live,
      async openOAuthUrl(url,userCode){
        if(mode!=='connect')throw Error('Existing Codex login could not be reused');
        if(userCode){const decision=await dialog.showMessageBox({type:'info',title:'Connect OpenAI',message:`Enter this code on the OpenAI sign-in page: ${userCode}`,buttons:['Continue','Cancel'],cancelId:1});if(decision.response!==0)throw Error('Provider sign-in cancelled')}
        await live();await shell.openExternal(url);
      }});
  return {
    list: (ownerId: string) => ensure().list(ownerId),
    listExisting: (ownerId: string) => fs.existsSync(path.join(profile, 'protected-local-accounts'))
      ? ensure().list(ownerId) : [],
    credential(ownerId: string, accountId: string, provider: LocalAccountProvider = 'codex') {
      const bytes=ensure().credential(ownerId,accountId,provider);
      if(!isCustomerMacStoreRuntime()||provider!=='codex')return bytes;
      try{return projectCustomerCodexOAuthCredential(bytes)}finally{bytes.fill(0)}
    },
    /** Native file selection grants one read, then only an encrypted copy is
     * retained. Existing cached accounts never open a picker or fresh OAuth. */
    async reuseCodex(principal:CustomerLocalOsPrincipal,signal:AbortSignal,assertScope:(owner:CustomerLocalOsPrincipal)=>Promise<unknown>,window?:BrowserWindow):Promise<LocalAccountReference>{
      const owner=Object.freeze({...principal}),live=async()=>{assertRuntime();if(closed||signal.aborted||owner.kind!=='customer-local-os-v1'||owner.uid!==process.getuid?.())throw customerCodexImportCancelled();await assertScope(owner)};
      await live();if(pending)throw Error('Another provider connection is in progress');
      const previous=this.listExisting(owner.installationId).find(account=>account.provider==='codex');if(previous)return previous;
      pending=true;let envelope:Buffer|undefined,credential:Buffer|undefined;
      try{
        const home=userInfo().homedir,file=customerExistingCodexFile(home);
        const options:Electron.OpenDialogOptions={title:'Use existing ChatGPT login',message:'Choose Codex’s auth.json to reuse this Mac’s ChatGPT login. Aglit keeps an encrypted copy and leaves the original file unchanged.',buttonLabel:'Use existing login',defaultPath:file,filters:[{name:'Codex login',extensions:['json']}],properties:['openFile','showHiddenFiles','noResolveAliases'],securityScopedBookmarks:false};
        const selected=window?await dialog.showOpenDialog(window,options):await dialog.showOpenDialog(options);
        await live();if(selected.canceled)throw customerCodexImportCancelled();
        if(selected.filePaths.length!==1||selected.filePaths[0]!==file)throw Error('Choose the existing Codex auth.json file');
        envelope=await importApprovedCustomerCodexFile({home,file:selected.filePaths[0],signal,assertOwner:live});
        credential=projectCustomerCodexOAuthCredential(envelope);
        const view=await readCodexAccountModels(credential,signal,live);await live();
        const accounts=ensure();if(accounts.list(owner.installationId).some(account=>account.provider==='codex'))throw Error('Original protected account changed');
        return isCustomerMacStoreRuntime()?accounts.enrollOAuthLibrary(owner.installationId,'codex',envelope,view.models.map(model=>model.id)):accounts.enroll(owner.installationId,'codex',credential);
      }catch(error){
        if(signal.aborted||error instanceof Error&&['Existing Codex login import cancelled','Choose the existing Codex auth.json file'].includes(error.message))throw error;
        throw Error('Existing Codex login could not be reused');
      }finally{envelope?.fill(0);credential?.fill(0);pending=false}
    },
    async codexModels(principal: CustomerLocalOsPrincipal, signal: AbortSignal, assertScope: (owner: CustomerLocalOsPrincipal) => Promise<unknown>) {
      const live = async () => {
        assertRuntime(); signal.throwIfAborted();
        if (closed || principal.uid !== process.getuid?.()) throw new Error('Account access revoked');
        await assertScope(principal);
      };
      await live();
      const account = this.listExisting(principal.installationId).find(value => value.provider === 'codex');
      if(isCustomerMacStoreRuntime()){
        if(!account)throw Error('Connect OpenAI before choosing a model');
        if(pending)throw Error('Another provider connection is in progress');pending=true;
        try{await codexOAuth(principal,'refresh',signal,live)}catch{if(signal.aborted)throw customerCodexImportCancelled();throw Error('Existing Codex login could not be reused')}finally{pending=false}
      }
      let credential:Buffer|undefined;
      try {
        credential = account ? this.credential(principal.installationId, account.id, 'codex') :
          await importExistingCustomerCodex({ home: app.getPath('home'), assertOwner: live, signal });
        const view=await readCodexAccountModels(credential,signal,live);
        if(isCustomerMacStoreRuntime()&&account){await live();ensure().updateOAuthLibraryModels(principal.installationId,account.id,'codex',view.status==='connected'?view.models.map(value=>value.id):[]);return {...view,accountId:account.id}}
        return view;
      } catch(error) {
        if(isCustomerMacStoreRuntime()&&account){await live();ensure().updateOAuthLibraryModels(principal.installationId,account.id,'codex',[]);throw Error('Existing Codex login could not be reused')}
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
        return await customerOAuthAccount({ provider, mode, ownerId: owner.installationId, vault: ensure(), signal,
          executable: options.oauthLibraryPath ?? path.join(process.resourcesPath, 'cli-proxy-api', 'cli-proxy-api'),
          profileRoot: path.join(profile, 'protected-local-accounts', 'oauth-profiles'),
          assertOwner: live,
          async openOAuthUrl(url, userCode) {
            if (userCode) {
              const choice = await dialog.showMessageBox({ type: 'info', title: 'Connect model provider',
                message: `Enter this code on the provider sign-in page: ${userCode}`,
                buttons: ['Continue', 'Cancel'], cancelId: 1 });
              if (choice.response !== 0) throw new Error('Provider sign-in cancelled');
            }
            await live(); await shell.openExternal(url);
          },
        });
      } finally { pending = false; }
    },
    async enrollLocalProvider(principal: CustomerLocalOsPrincipal, provider: CustomerLocalProvider, signal: AbortSignal,
      assertScope: (owner: CustomerLocalOsPrincipal) => Promise<unknown>) {
      const owner = Object.freeze({ ...principal });
      const live = async () => {
        assertRuntime();
        if (closed || signal.aborted || owner.kind !== 'customer-local-os-v1' || owner.uid !== process.getuid?.()) throw new Error('Account import revoked');
        await assertScope(owner);
      };
      await live();
      if (!customerMacLocalProviders.includes(provider) || pending) throw new Error('Account import unavailable');
      const accounts = ensure(), previous = accounts.list(owner.installationId).find(v => v.provider === provider);
      if (previous) { await live(); return previous; }
      if (provider !== 'codex') throw new Error('Connect the provider with OAuth before continuing');
      if(isCustomerMacStoreRuntime())throw new Error('Sign in to Codex inside your mini computer');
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
    dispose() { closed = true; key?.fill(0); key = undefined; vault = undefined; },
  };
}

import {parseOAuthProxyCredential} from '../../model-proxy-service/src/oauth-proxy-library';
import { readCodexAccountModels } from '../../model-proxy-service/src/codex-account-models';
import {loginCustomerWindowsCodex} from './customer-windows-codex-login';
import { resolveCustomerWindowsCodexLoginCommand } from './customer-windows-codex-command';
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {readCustomerWindowsNativeOwner} from '../../desktop-app/electron/customer-windows-native';
import {ensureCustomerWindowsPrivateDirectory,runCustomerWindowsVerification} from './customer-windows-guest-custody';
import {isPrivateCustomerProfile} from '../../desktop-app/electron/customer-host-package';
import {loginCustomerCodex} from './customer-codex-login';
import {windowsRecordStorage,type CustomerWindowsStorage} from './customer-windows-record-storage';

type Provider='codex'|'claude'|'grok'|'muse'|'antigravity';
const providers:readonly Provider[]=['codex','claude','grok','muse','antigravity'];
const historicalProviders:readonly string[]=[...providers,'gemini'];
// Other OAuth providers currently have a qualified Mac helper only. Keep the
// Windows account flow scoped to its actual supported credential adapter.
const windowsProviders=['codex'] as const;
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
export interface CustomerWindowsAccountReference {provider:Provider;accountId:string;vmId:string}
export interface CustomerWindowsAccountDependencies {
  profile:string;home:string;assertRuntime():void;
  protectedStorage:CustomerWindowsStorage;
  /** Actual native guest custody proof; a renderer-supplied VM ID is insufficient. */
  assertEnrolledVm(vmId:string):Promise<void>;
  assertImportConsent(providers:readonly Provider[],vmId:string):Promise<void>;
}
const accountFileScript=String.raw`
$ErrorActionPreference='Stop'
$r=[Console]::In.ReadToEnd()|ConvertFrom-Json
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
foreach($p in @($r.directory,$r.file)){
 $item=Get-Item -LiteralPath $p -Force
 if($item.Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Default account path required'}
 $acl=Get-Acl -LiteralPath $p
 # An elevated Codex install may own its directory as Administrators. The
 # credential leaf must still belong to this actual Windows user.
 $owners=if($p -ceq $r.directory){@($sid,'S-1-5-18','S-1-5-32-544')}else{@($sid)}
 if($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -notin $owners){throw 'Native account owner required'}
 $writes=[Security.AccessControl.FileSystemRights]::Write -bor [Security.AccessControl.FileSystemRights]::Delete -bor [Security.AccessControl.FileSystemRights]::DeleteSubdirectoriesAndFiles -bor [Security.AccessControl.FileSystemRights]::ChangePermissions -bor [Security.AccessControl.FileSystemRights]::TakeOwnership
 foreach($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){
  # Codex grants its sandbox read-only access; that cannot replace the login.
  if($rule.AccessControlType -eq 'Allow' -and $rule.IdentityReference.Value -notin @($sid,'S-1-5-18','S-1-5-32-544') -and ($rule.FileSystemRights -band $writes)){throw 'Account must belong to this Windows user'}
 }
}
[Console]::Write('owned')
`;
function normalize(provider:Provider,input:Buffer):Buffer {
  if(input.length<1||input.length>65536)throw new Error('Provider account unavailable');
  const v=JSON.parse(input.toString('utf8'));
  const token=(value:unknown):value is string=>typeof value==='string'&&Boolean(value.trim())&&value.length<=65536;
  if(!v||typeof v!=='object'||Array.isArray(v))throw new Error('Provider account unavailable');
  if(provider!=='codex'&&v.kind==='aglit-oauth-library-credential-v1'){
    if(provider==='antigravity')throw Error('OAuth provider unavailable');
    parseOAuthProxyCredential(input,provider);return Buffer.from(input);
  }
  if(provider==='muse'||provider==='antigravity')throw Error('Provider OAuth login required');
  if(provider==='codex'){
    if((v.auth_mode!=null&&v.auth_mode!=='chatgpt')||v.OPENAI_API_KEY||v.employee_identity||v.personal_access_token||v.bedrock_api_key||v.bedrock_access_keys||
      !token(v.tokens?.access_token)||!token(v.tokens?.refresh_token)||!token(v.tokens?.id_token)||
      (v.tokens.account_id!=null&&(!token(v.tokens.account_id)||v.tokens.account_id.length>256)))throw new Error('Provider account unavailable');
    return Buffer.from(JSON.stringify({auth_mode:'chatgpt',tokens:{access_token:v.tokens.access_token,refresh_token:v.tokens.refresh_token,id_token:v.tokens.id_token,
      ...(v.tokens.account_id?{account_id:v.tokens.account_id}: {})}}));
  }
  if(provider==='claude'){
    const oauth=v.claudeAiOauth;
    if(v.apiKey||v.primaryApiKey||v.ANTHROPIC_API_KEY||!token(oauth?.accessToken)||!token(oauth?.refreshToken)||!Number.isFinite(oauth.expiresAt)||
      !Array.isArray(oauth.scopes)||oauth.scopes.length>32||!oauth.scopes.every((scope:unknown)=>typeof scope==='string'&&scope.length<256))throw new Error('Provider account unavailable');
    return Buffer.from(JSON.stringify({claudeAiOauth:{accessToken:oauth.accessToken,refreshToken:oauth.refreshToken,expiresAt:oauth.expiresAt,scopes:oauth.scopes}}));
  }
  const keys=['https://auth.x.ai','https://auth.x.ai/'].filter(key=>Object.hasOwn(v,key));
  if(keys.length>1)throw new Error('Provider account unavailable');
  const record=keys.length?v[keys[0]]:v;
  if(!record||typeof record!=='object'||Array.isArray(record)||(!keys.length&&(Object.keys(v).some(key=>key.startsWith('http'))||
    (record.issuer!==undefined&&!['https://auth.x.ai','https://auth.x.ai/'].includes(record.issuer)))))throw new Error('Provider account unavailable');
  const tokens=record.tokens??record;
  const access=tokens.key??tokens.access_token;const refresh=tokens.refresh_token??record.refresh_token;
  const expires=tokens.expires_at??record.expires_at;const client=record.oidc_client_id??record.client_id;
  if(!token(access)||/^xai[-_]/i.test(access)||!token(refresh)||(expires!==undefined&&(typeof expires!=='string'||!Number.isFinite(Date.parse(expires))))||
    (client!==undefined&&(typeof client!=='string'||!/^[A-Za-z0-9._-]{1,128}$/.test(client))))throw new Error('Provider account unavailable');
  return Buffer.from(JSON.stringify({'https://auth.x.ai':{key:access,refresh_token:refresh,...(expires?{expires_at:expires}:{}),...(client?{oidc_client_id:client}:{})}}));
}
/** Native Windows-only private-profile custody. No HTTP account API is changed. */
export function createCustomerWindowsAccounts(deps:CustomerWindowsAccountDependencies){
  const storage=windowsRecordStorage(deps.protectedStorage);
  let adopted:{sid:string;hostBinding:string}|undefined;
  let importing=false;
  const directory=path.win32.join(deps.profile,'customer-windows-accounts-v1');
  const live=async()=>{
    deps.assertRuntime();
    if(process.platform!=='win32'||!isPrivateCustomerProfile(deps.profile)||!storage.isAvailable())throw new Error('Windows protected accounts unavailable');
    const facts=await readCustomerWindowsNativeOwner();
    if(adopted&&(adopted.sid!==facts.sid||adopted.hostBinding!==facts.hostBinding))throw new Error('Native account owner changed');
    adopted??={sid:facts.sid,hostBinding:facts.hostBinding};
    return adopted;
  };
  const file=async(provider:Provider)=>{
    await live();
    if(!path.win32.isAbsolute(deps.home)||(await fs.promises.realpath(deps.home)).toLowerCase()!==deps.home.toLowerCase())throw new Error('Native user home required');
    if(provider==='muse'||provider==='antigravity')throw Error('Provider OAuth login required');
    const parent=path.win32.join(deps.home,{codex:'.codex',claude:'.claude',grok:'.grok'}[provider]);
    const target=path.win32.join(parent,provider==='claude'?'.credentials.json':'auth.json');
    const st=await fs.promises.lstat(target);
    if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||st.size<1||st.size>65536||(await fs.promises.realpath(target)).toLowerCase()!==target.toLowerCase()||
      await runCustomerWindowsVerification(accountFileScript,{directory:parent,file:target})!=='owned')throw new Error('Provider account unavailable');
    return target;
  };
  type AccountIndex={kind:'customer-windows-account-index-v1';sid:string;hostBinding:string;vmId:string;accounts:Partial<Record<Provider|'gemini',string>>};
  const readIndex=async(vmId:string):Promise<AccountIndex>=>{
    const owner=await live();const target=path.win32.join(directory,'index-'+vmId+'.dpapi');
    const empty:AccountIndex={kind:'customer-windows-account-index-v1',...owner,vmId,accounts:{}};
    let st:fs.Stats;try{st=await fs.promises.lstat(target);}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return empty;throw error;}
    if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||st.size>32768||(await fs.promises.realpath(target)).toLowerCase()!==target.toLowerCase())throw new Error('Private fixed account index required');
    const fd=await fs.promises.open(target,'r');let bytes:Buffer|undefined;
    try{const before=await fd.stat();if(before.ino!==st.ino||before.dev!==st.dev||before.size!==st.size)throw Error();bytes=Buffer.alloc(before.size);let offset=0;while(offset<bytes.length){const read=await fd.read(bytes,offset,bytes.length-offset,offset);if(!read.bytesRead)throw Error();offset+=read.bytesRead;}const after=await fd.stat();const current=await fs.promises.lstat(target);if(after.size!==before.size||after.mtimeMs!==before.mtimeMs||after.ctimeMs!==before.ctimeMs||current.ino!==before.ino||current.dev!==before.dev)throw Error();
     const value=JSON.parse(storage.decodeString(bytes));if(!value||Object.keys(value).sort().join(',')!=='accounts,hostBinding,kind,sid,vmId'||value.kind!==empty.kind||value.sid!==owner.sid||value.hostBinding!==owner.hostBinding||value.vmId!==vmId||!value.accounts||typeof value.accounts!=='object'||Array.isArray(value.accounts)||Object.entries(value.accounts).some(([provider,id])=>!historicalProviders.includes(provider)||typeof id!=='string'||!uuid.test(id)))throw Error();return value;
    }catch{throw new Error('Original native account index required');}finally{bytes?.fill(0);await fd.close();}
  };
  const writeIndex=async(index:AccountIndex)=>{
    const owner=await live();await deps.assertEnrolledVm(index.vmId);if(index.sid!==owner.sid||index.hostBinding!==owner.hostBinding)throw new Error('Original native account index required');
    const target=path.win32.join(directory,'index-'+index.vmId+'.dpapi');const temp=path.win32.join(directory,'index-'+randomUUID()+'.tmp');const bytes=storage.encodeString(JSON.stringify(index));
    try{await fs.promises.writeFile(temp,bytes,{flag:'wx'});await fs.promises.rename(temp,target);}finally{bytes.fill(0);const st=await fs.promises.lstat(temp).catch(()=>null);if(st?.isFile()&&!st.isSymbolicLink()&&st.nlink===1)await fs.promises.unlink(temp);}
  };
  const readLogin=async():Promise<Buffer|null>=>{
    const owner=await live(),target=path.win32.join(directory,'codex-login.dpapi');
    const st=await fs.promises.lstat(target).catch(error=>{if(error.code==='ENOENT')return null;throw error;});if(!st)return null;
    if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||st.size>256*1024||(await fs.promises.realpath(target)).toLowerCase()!==target.toLowerCase())throw Error('Private Codex login required');
    let bytes:Buffer|undefined,credential:Buffer|undefined;
    try{bytes=await fs.promises.readFile(target);const value=JSON.parse(storage.decodeString(bytes));
      if(!value||Object.keys(value).sort().join(',')!=='credential,hostBinding,kind,sid'||value.kind!=='customer-windows-codex-login-v1'||value.sid!==owner.sid||value.hostBinding!==owner.hostBinding||typeof value.credential!=='string')throw Error('Original Codex login required');
      credential=Buffer.from(value.credential,'base64');return normalize('codex',credential);
    }finally{bytes?.fill(0);credential?.fill(0);}
  };
  const api={
    async codexModels(signal: AbortSignal, vmId?: string) {
      await live(); signal.throwIfAborted();
      let credential: Buffer | null = null;
      if (vmId) {
        if(!uuid.test(vmId))throw Error('Original enrolled mini computer required');
        // The owner-bound index can select a preserved guest login. An empty
        // index leaves this read scoped to the Host's own account catalog.
        const accountId = (await readIndex(vmId)).accounts.codex;
        if (accountId) credential = await api.credential({ provider: 'codex', accountId, vmId });
      }
      credential ??= await readLogin();
      if (!credential) {
        const target = await file('codex');
        const bytes = await fs.promises.readFile(target);
        try { credential = normalize('codex', bytes); await file('codex'); }
        finally { bytes.fill(0); }
      }
      try { return await readCodexAccountModels(credential, signal, live); }
      finally { credential.fill(0); }
    },
    async signIn(signal:AbortSignal){
      await live();if(importing)throw Error('Provider import already pending');importing=true;
      let credential:Buffer|undefined,normalized:Buffer|undefined,encoded:Buffer|undefined;
      const temporary=path.win32.join(directory,'login-'+randomUUID()+'.tmp');
      try{await ensureCustomerWindowsPrivateDirectory(directory);
        credential=await loginCustomerWindowsCodex({profile:directory,assertOwner:live,signal});normalized=normalize('codex',credential);
        const owner=await live();signal.throwIfAborted();encoded=storage.encodeString(JSON.stringify({kind:'customer-windows-codex-login-v1',...owner,credential:normalized.toString('base64')}));
        await fs.promises.writeFile(temporary,encoded,{flag:'wx'});await fs.promises.rename(temporary,path.win32.join(directory,'codex-login.dpapi'));
      }finally{credential?.fill(0);normalized?.fill(0);encoded?.fill(0);await fs.promises.unlink(temporary).catch(()=>{});importing=false;}
    },
    /** Setup presentation only: an indexed slot is not a live guest/login grant. */
    async detectSetup(vmId?:string){
      await live();
      if(vmId){
        if(!uuid.test(vmId))throw Error('Original enrolled mini computer required');
        const index=await readIndex(vmId);
        if(index.accounts.codex)return[{provider:'codex' as const,status:'available' as const,source:'protected-local-login' as const}];
      }
      return api.detect();
    },
    async detect(vmId?:string){
      await live();
      if(vmId){
        if(!uuid.test(vmId))throw Error('Original enrolled mini computer required');
        const index=await readIndex(vmId),accountId=index.accounts.codex;
        if(accountId){const credential=await api.credential({provider:'codex',accountId,vmId});credential.fill(0);return[{provider:'codex' as const,status:'available' as const,source:'protected-local-login' as const}];}
      }

      return Promise.all(windowsProviders.map(async provider=>{try{const saved=await readLogin();if(saved){saved.fill(0);return{provider,status:'available' as const,source:'protected-local-login' as const};}
        const target=await file(provider);let bytes:Buffer|undefined,normalized:Buffer|undefined;
        try{bytes=await fs.promises.readFile(target);normalized=normalize(provider,bytes);await file(provider);return{provider,status:'available' as const,source:'default-file' as const};}
        finally{bytes?.fill(0);normalized?.fill(0);}}
        catch(error){return{provider,status:(error as NodeJS.ErrnoException).code==='ENOENT'?'missing' as const:'unavailable' as const};}}));
    },
    /** Resolve this guest's preserved encrypted login before looking at host auth. */
    async hasCodexLogin(vmId:string):Promise<boolean>{
      if(!uuid.test(vmId))throw Error('Original enrolled mini computer required');
      await live();await deps.assertEnrolledVm(vmId);
      const index=await readIndex(vmId),accountId=index.accounts.codex;
      if(accountId){const credential=await api.credential({provider:'codex',accountId,vmId});credential.fill(0);return true;}
      return (await api.detect()).some(account=>account.provider==='codex'&&account.status==='available');
    },
    async importSelected(selected:readonly Provider[],vmId:string,signal?:AbortSignal):Promise<CustomerWindowsAccountReference[]>{
      if(!uuid.test(vmId)||!Array.isArray(selected)||selected.length!==1||selected[0]!=='codex')throw new Error('Explicit Codex selection required');
      const providers: readonly Provider[] = selected;
      if(importing)throw new Error('Provider import already pending');
      importing=true;
      try{
      if(signal?.aborted)throw new Error('Provider import cancelled');
      await live();await deps.assertEnrolledVm(vmId);
      if(signal?.aborted)throw new Error('Provider import cancelled');
      await ensureCustomerWindowsPrivateDirectory(directory);
      const index=await readIndex(vmId);
      if(providers.some(provider=>!index.accounts[provider])){await deps.assertImportConsent(selected,vmId);await live();await deps.assertEnrolledVm(vmId);if(signal?.aborted)throw Error('Provider import cancelled');}
      const result:CustomerWindowsAccountReference[]=[];
      for(const provider of providers){
        if(signal?.aborted)throw new Error('Provider import cancelled');
        const existing=index.accounts[provider];if(existing){const reference={provider,accountId:existing,vmId};const verified=await api.credential(reference);verified.fill(0);result.push(reference);continue;}
        const login=await readLogin();
        if(login){try{const owner=await live();await deps.assertEnrolledVm(vmId);if(signal?.aborted)throw Error('Provider import cancelled');
          const accountId=randomUUID(),encoded=storage.encodeString(JSON.stringify({kind:'customer-windows-account-v1',...owner,provider,accountId,vmId,credential:login.toString('base64')}));
          try{await fs.promises.writeFile(path.win32.join(directory,accountId+'.dpapi'),encoded,{flag:'wx'});}finally{encoded.fill(0);}
          index.accounts[provider]=accountId;await writeIndex(index);result.push({provider,accountId,vmId});continue;
        }finally{login.fill(0);}}
        const target=await file(provider);const pathStat=await fs.promises.lstat(target);const handle=await fs.promises.open(target,'r');let input:Buffer|undefined;let normalized:Buffer|undefined;
        try{
          const before=await handle.stat();if(!before.isFile()||before.size>65536||before.nlink!==1||before.ino!==pathStat.ino||before.dev!==pathStat.dev)throw new Error('Provider account unavailable');
          input=Buffer.alloc(before.size);let offset=0;
          while(offset<input.length){const read=await handle.read(input,offset,input.length-offset,offset);if(!read.bytesRead)throw new Error('Provider account changed');offset+=read.bytesRead;}
          const after=await handle.stat();
          const current=await fs.promises.lstat(target);
          if(current.ino!==before.ino||current.dev!==before.dev||input.length!==before.size||after.size!==before.size||after.mtimeMs!==before.mtimeMs||after.ctimeMs!==before.ctimeMs||await file(provider)!==target)throw new Error('Provider account changed');
          normalized=normalize(provider,input);const owner=await live();await deps.assertEnrolledVm(vmId);
          if(signal?.aborted)throw new Error('Provider import cancelled');
          const accountId=randomUUID();
          const encrypted=storage.encodeString(JSON.stringify({kind:'customer-windows-account-v1',...owner,provider,accountId,vmId,credential:normalized.toString('base64')}));
          try{await fs.promises.writeFile(path.win32.join(directory,accountId+'.dpapi'),encrypted,{flag:'wx'});}finally{encrypted.fill(0);}
          index.accounts[provider]=accountId;await writeIndex(index);result.push({provider,accountId,vmId});
        }finally{input?.fill(0);normalized?.fill(0);await handle.close();}
      }
      return result;
      }finally{importing=false;}
    },
    async existingReference(vmId:string,provider:Provider):Promise<CustomerWindowsAccountReference|null>{
      if(!uuid.test(vmId)||!providers.includes(provider))throw Error('Original provider selection required');
      await deps.assertEnrolledVm(vmId);const accountId=(await readIndex(vmId)).accounts[provider];return accountId?{provider,accountId,vmId}:null;
    },
    async hasProviderSelection(vmId:string,provider:Provider){
      if(!uuid.test(vmId)||!providers.includes(provider))throw Error('Original provider selection required');
      return Boolean((await readIndex(vmId)).accounts[provider]);
    },
    async importOAuth(provider:Exclude<Provider,'codex'>,accountId:string,vmId:string,credential:Buffer,signal:AbortSignal):Promise<CustomerWindowsAccountReference>{
      if(!['grok','claude','muse'].includes(provider)||!uuid.test(accountId)||!uuid.test(vmId))throw Error('Selected OAuth account required');
      const normalized=normalize(provider,credential);
      try{
        signal.throwIfAborted();await live();await deps.assertEnrolledVm(vmId);
        if(importing)throw Error('Provider import already pending');importing=true;
        try{
          await ensureCustomerWindowsPrivateDirectory(directory);const index=await readIndex(vmId);
          const reference={provider,accountId,vmId};
          if(index.accounts[provider]){if(index.accounts[provider]!==accountId)throw Error('Existing guest provider preserved');const previous=await api.credential(reference);previous.fill(0);return reference;}
          await deps.assertImportConsent([provider],vmId);const owner=await live();await deps.assertEnrolledVm(vmId);signal.throwIfAborted();
          if(JSON.stringify(await readIndex(vmId))!==JSON.stringify(index))throw Error('Selected account index changed');
          const encoded=storage.encodeString(JSON.stringify({kind:'customer-windows-account-v1',...owner,provider,accountId,vmId,credential:normalized.toString('base64')}));
          try{await fs.promises.writeFile(path.win32.join(directory,accountId+'.dpapi'),encoded,{flag:'wx'});}finally{encoded.fill(0);}
          index.accounts[provider]=accountId;await writeIndex(index);return reference;
        }finally{importing=false;}
      }finally{normalized.fill(0);}
    },
    /** A new official OAuth login is enrolled only when no preserved login exists. */
    async signInCodex(vmId:string,signal:AbortSignal,assertOwner:()=>Promise<unknown>):Promise<void>{
      const current=async()=>{await live();await assertOwner();signal.throwIfAborted();await deps.assertEnrolledVm(vmId);};
      await current();
      if(await api.hasCodexLogin(vmId))return;
      if(importing)throw Error('Provider import already pending');
      importing=true;let credential:Buffer|undefined;
      try{
        await ensureCustomerWindowsPrivateDirectory(directory);
        const index=await readIndex(vmId);
        const command=await resolveCustomerWindowsCodexLoginCommand(deps.profile,current,signal);
        credential=await loginCustomerCodex({root:deps.profile,command,assertOwner:current,signal});
        const normalized=normalize('codex',credential);credential.fill(0);credential=normalized;
        await current();
        // Never replace a concurrent native enrollment or any existing guest account.
        if(JSON.stringify(await readIndex(vmId))!==JSON.stringify(index)||await api.hasCodexLogin(vmId))throw Error('Existing Codex login preserved');
        const owner=await live(),accountId=randomUUID();
        const encrypted=storage.encodeString(JSON.stringify({kind:'customer-windows-account-v1',...owner,provider:'codex',accountId,vmId,credential:credential.toString('base64')}));
        try{await fs.promises.writeFile(path.win32.join(directory,accountId+'.dpapi'),encrypted,{flag:'wx'});}finally{encrypted.fill(0);}
        index.accounts.codex=accountId;await writeIndex(index);
      }finally{credential?.fill(0);importing=false;}
    },
    /** Main-only inference/guest-copy consumer; never expose this on renderer IPC. */
    async credential(reference:CustomerWindowsAccountReference):Promise<Buffer>{
      if(!reference||Object.keys(reference).sort().join(',')!=='accountId,provider,vmId'||!uuid.test(reference.accountId)||!uuid.test(reference.vmId)||!providers.includes(reference.provider))throw new Error('Native account reference required');
      const owner=await live();await deps.assertEnrolledVm(reference.vmId);await ensureCustomerWindowsPrivateDirectory(directory);
      const index=await readIndex(reference.vmId);
      if(index.accounts[reference.provider]!==reference.accountId)throw new Error('Original selected account index required');
      const target=path.win32.join(directory,reference.accountId+'.dpapi');const st=await fs.promises.lstat(target);
      if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||st.size>256*1024||(await fs.promises.realpath(target)).toLowerCase()!==target.toLowerCase())throw new Error('Protected account unavailable');
      const handle=await fs.promises.open(target,'r');let encrypted:Buffer|undefined;let original:Buffer|undefined;
      try{
        const before=await handle.stat();if(!before.isFile()||before.nlink!==1||before.size>256*1024||before.ino!==st.ino||before.dev!==st.dev)throw new Error('Protected account changed');
        encrypted=Buffer.alloc(before.size);let offset=0;
        while(offset<encrypted.length){const read=await handle.read(encrypted,offset,encrypted.length-offset,offset);if(!read.bytesRead)throw new Error('Protected account changed');offset+=read.bytesRead;}
        const after=await handle.stat();const current=await fs.promises.lstat(target);
        if(after.size!==before.size||after.mtimeMs!==before.mtimeMs||after.ctimeMs!==before.ctimeMs||current.ino!==before.ino||current.dev!==before.dev)throw new Error('Protected account changed');
        const v=JSON.parse(storage.decodeString(encrypted));
        if(!v||Object.keys(v).sort().join(',')!=='accountId,credential,hostBinding,kind,provider,sid,vmId'||v.kind!=='customer-windows-account-v1'||v.sid!==owner.sid||v.hostBinding!==owner.hostBinding||v.vmId!==reference.vmId||v.accountId!==reference.accountId||v.provider!==reference.provider||typeof v.credential!=='string'||!/^[A-Za-z0-9+/]+={0,2}$/.test(v.credential))throw new Error('Native protected account scope changed');
        original=Buffer.from(v.credential,'base64');await live();await deps.assertEnrolledVm(reference.vmId);return normalize(reference.provider,original);
      }finally{encrypted?.fill(0);original?.fill(0);await handle.close();}
    },
  };return api;
}

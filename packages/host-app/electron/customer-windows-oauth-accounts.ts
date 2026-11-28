import fs from 'node:fs';
import path from 'node:path';
import {randomBytes} from 'node:crypto';
import {LocalAccountVault} from '../../host-setup-shared/src/native/local-account-vault';
import {assertDirectory,assertFile,createPrivateDirectory} from '../../host-setup-shared/src/native/oauth-proxy-filesystem.cjs';
import {customerOAuthAccount} from './customer-oauth-account';
import {readCustomerWindowsNativeOwner} from '../../desktop-app/electron/customer-windows-native';
import {windowsRecordStorage,type CustomerWindowsStorage} from './customer-windows-record-storage';
import type {CustomerOAuthProvider} from '../../host-setup-shared/src/contracts/customer-oauth-account';
import {parseCustomerOAuthCodeRequest} from '../../host-setup-shared/src/contracts/customer-oauth-account';

/** Same OAuth lifecycle and sealed account vault as Mac; Windows supplies native
 * SID/host custody and the existing Windows record encoding. Never renderer paths. */
export function createCustomerWindowsOAuthAccounts(deps:{profile:string;resources:string;storage:CustomerWindowsStorage;assertRuntime():void;oauthWindow?():import('electron').BrowserWindow|null;openOAuthUrl(url:string):Promise<void>}){
  const root=path.join(deps.profile,'windows-oauth-accounts-v1'),storage=windowsRecordStorage(deps.storage);
  let owner:string|undefined,key:Buffer|undefined,vault:LocalAccountVault|undefined,pending=false;
  let completeCode:((code:string)=>Promise<void>)|undefined;
  const ensureDirectory=(file:string)=>{try{assertDirectory(file);}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;createPrivateDirectory(file);}};
  const live=async()=>{
    deps.assertRuntime();assertDirectory(deps.profile);
    const facts=await readCustomerWindowsNativeOwner(),scope=facts.sid+':'+facts.hostBinding;
    if(owner&&owner!==scope)throw Error('Original Windows OAuth owner changed');owner=scope;
    if(!vault){
      ensureDirectory(root);
      const keyFile=path.join(root,'vault-key.dpapi');
      if(!fs.existsSync(keyFile)){
        const fresh=randomBytes(32),encoded=storage.encodeString(JSON.stringify({kind:'customer-windows-oauth-key-v1',owner:scope,key:fresh.toString('base64')}));
        try{fs.writeFileSync(keyFile,encoded,{flag:'wx'});}finally{fresh.fill(0);encoded.fill(0);}
      }
      const st=assertFile(keyFile);if(st.size>4096)throw Error('Bounded Windows OAuth key required');
      const encoded=fs.readFileSync(keyFile);let record;
      try{record=JSON.parse(storage.decodeString(encoded));}finally{encoded.fill(0);}
      if(!record||Object.keys(record).sort().join(',')!=='key,kind,owner'||record.kind!=='customer-windows-oauth-key-v1'||record.owner!==scope||typeof record.key!=='string'||! /^[A-Za-z0-9+/]{43}=$/.test(record.key))throw Error('Original Windows OAuth key required');
      key=Buffer.from(record.key,'base64');
      vault=new LocalAccountVault(root,key,{}, {ensureDirectory,assertDirectory,assertFile});
    }
    return scope;
  };
  return {
    async account(provider:CustomerOAuthProvider,mode:'connect'|'refresh',signal:AbortSignal,assertScope:()=>Promise<unknown>){
      const scope=await live();await assertScope();signal.throwIfAborted();
      if(pending)throw Error('Another provider connection is in progress');pending=true;
      try{return await customerOAuthAccount({provider,mode,ownerId:scope,vault:vault!,signal,
        executable:path.join(deps.resources,'cli-proxy-api','cli-proxy-api.exe'),profileRoot:root,
        assertOwner:async()=>{await live();await assertScope();signal.throwIfAborted();},
        assertCredentialOwner:live, oauthWindow:deps.oauthWindow,
        registerCodeCompletion(complete){completeCode=async code=>{await live();await assertScope();signal.throwIfAborted();await complete(code);};return()=>{completeCode=undefined;};},
        openOAuthUrl:deps.openOAuthUrl});
      }finally{pending=false;}
    },
    async list(){const scope=await live();return vault!.list(scope);},
    async complete(input:unknown){const request=parseCustomerOAuthCodeRequest(input);await live();if(!completeCode)throw Error('Start Grok sign-in before entering its code');await completeCode(request.code);},
    async credential(provider:CustomerOAuthProvider,accountId:string){const scope=await live();return vault!.credential(scope,accountId,provider);},
    // The controller joins the active account operation before releasing custody.
    dispose(){if(pending)throw Error('Join Windows OAuth before disposal');key?.fill(0);key=undefined;vault=undefined;},
  };
}

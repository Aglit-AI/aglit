import fs from 'node:fs';
import path from 'node:path';
import { randomUUID,createPublicKey } from 'node:crypto';
import { PathManager } from '../../utils/path-manager';
import { getDefaultPublicApiBaseUrl } from '../../config/remote-config';
import { accountServerOrigin } from '../../../../../host-setup-shared/src/account-server/origin';
import type { AccountServerSelection } from '../../../../../host-setup-shared/src/account-server/controller';
// Resolving the user-data folder checks (and may create) it; do that once per configured location.
let resolvedFile:{key:string;file:string}|null=null;
const file=()=>{const key=`${process.env.AGLIT_USER_DATA_PATH??''}|${process.env.AGLIT_DESKTOP_ENVIRONMENT??''}|${process.env.NODE_ENV??''}`;if(resolvedFile?.key!==key)resolvedFile={key,file:path.join(PathManager.getUserDataPath(),'account-server.json')};return resolvedFile.file;};
// Every session check reads the selection, thousands of times per second while the
// notifications list loads. An unchanged file (same identity) skips re-reading, parsing
// and key validation, and the identity itself is re-checked at most once per second.
// In-process writes reset the cache immediately; out-of-process edits apply within 1 s.
const SELECTION_RECHECK_MS=1000;
let parsedSelection:{identity:string;state:AccountServerSelection;checkedAt:number}|null=null;
export function readAccountServerSelection():AccountServerSelection{
 if(parsedSelection&&Date.now()-parsedSelection.checkedAt<SELECTION_RECHECK_MS&&parsedSelection.identity.endsWith(`:${process.env.AGLIT_ACCOUNT_ALLOW_LOOPBACK_HTTP==='1'}`))return {...parsedSelection.state};
 let text:string,identity:string;try{const stat=fs.lstatSync(file());if(!stat.isFile()||stat.isSymbolicLink()||stat.size>4096)throw Error('Account server configuration unavailable');identity=`${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}:${process.env.AGLIT_ACCOUNT_ALLOW_LOOPBACK_HTTP==='1'}`;if(parsedSelection?.identity===identity){parsedSelection.checkedAt=Date.now();return {...parsedSelection.state};}text=fs.readFileSync(file(),'utf8');}catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT'){parsedSelection=null;return {origin:null,revision:'hosted'};}throw e;}
 parsedSelection=null;
 const state=JSON.parse(text);if(!state||Object.keys(state).some(key=>!['origin','revision','workerIdentityPublicKey'].includes(key))||typeof state.revision!=='string'||state.origin!==null&&(typeof state.origin!=='string'||accountServerOrigin(state.origin,process.env.AGLIT_ACCOUNT_ALLOW_LOOPBACK_HTTP==='1')!==state.origin))throw Error('Account server configuration invalid');
 validateWorkerKey(state);
 const selection:AccountServerSelection=isDefaultOrigin(state.origin)?{origin:null,revision:state.revision}:state;
 parsedSelection={identity,state:{...selection},checkedAt:Date.now()};
 return {...selection};
}
// Before 2174578c0a the default server entered by address was saved as a company
// server. That selection rejects every hosted session and leaves sign-out and
// sign-in stuck, so it is read as the default server it names.
function isDefaultOrigin(origin:string|null){
 if(!origin)return false;
 try{return new URL(getDefaultPublicApiBaseUrl()).origin===origin;}catch{return false;}
}
function validateWorkerKey(state:AccountServerSelection){
 if(state.origin===null){if(state.workerIdentityPublicKey!==undefined)throw Error('Unexpected hosted signing key');return;}
 if(typeof state.workerIdentityPublicKey!=='string'||state.workerIdentityPublicKey.length>8192)throw Error('Company server signing key unavailable. Select the server again.');
 const key=createPublicKey({key:Buffer.from(state.workerIdentityPublicKey,'base64'),format:'der',type:'spki'});
 if(key.asymmetricKeyType!=='rsa'||(key.asymmetricKeyDetails?.modulusLength??0)<2048)throw Error('Company server signing key invalid');
}
export function writeAccountServerSelection(value:AccountServerSelection){validateWorkerKey(value);parsedSelection=null;const temp=file()+'.'+randomUUID();fs.writeFileSync(temp,JSON.stringify(value),{mode:0o600,flag:'wx'});try{fs.renameSync(temp,file());}finally{try{fs.unlinkSync(temp);}catch{}}}
export const selectedAccountServerOrigin=()=>readAccountServerSelection().origin;

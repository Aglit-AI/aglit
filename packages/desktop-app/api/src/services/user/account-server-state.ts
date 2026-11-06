import fs from 'node:fs';
import path from 'node:path';
import { randomUUID,createPublicKey } from 'node:crypto';
import { PathManager } from '../../utils/path-manager';
import { accountServerOrigin,type AccountServerSelection } from '../../../../../host-setup-shared/src/account-server/controller';
const file=()=>path.join(PathManager.getUserDataPath(),'account-server.json');
export function readAccountServerSelection():AccountServerSelection{
 let text:string;try{const stat=fs.lstatSync(file());if(!stat.isFile()||stat.isSymbolicLink()||stat.size>4096)throw Error('Account server configuration unavailable');text=fs.readFileSync(file(),'utf8');}catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')return {origin:null,revision:'hosted'};throw e;}
 const state=JSON.parse(text);if(!state||Object.keys(state).some(key=>!['origin','revision','workerIdentityPublicKey'].includes(key))||typeof state.revision!=='string'||state.origin!==null&&(typeof state.origin!=='string'||accountServerOrigin(state.origin,process.env.AGLIT_ACCOUNT_ALLOW_LOOPBACK_HTTP==='1')!==state.origin))throw Error('Account server configuration invalid');
 validateWorkerKey(state);
 return state;
}
function validateWorkerKey(state:AccountServerSelection){
 if(state.origin===null){if(state.workerIdentityPublicKey!==undefined)throw Error('Unexpected hosted signing key');return;}
 if(typeof state.workerIdentityPublicKey!=='string'||state.workerIdentityPublicKey.length>8192)throw Error('Company server signing key unavailable. Select the server again.');
 const key=createPublicKey({key:Buffer.from(state.workerIdentityPublicKey,'base64'),format:'der',type:'spki'});
 if(key.asymmetricKeyType!=='rsa'||(key.asymmetricKeyDetails?.modulusLength??0)<2048)throw Error('Company server signing key invalid');
}
export function writeAccountServerSelection(value:AccountServerSelection){validateWorkerKey(value);const temp=file()+'.'+randomUUID();fs.writeFileSync(temp,JSON.stringify(value),{mode:0o600,flag:'wx'});try{fs.renameSync(temp,file());}finally{try{fs.unlinkSync(temp);}catch{}}}
export const selectedAccountServerOrigin=()=>readAccountServerSelection().origin;

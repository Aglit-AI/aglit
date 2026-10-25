import fs from 'node:fs';
import path from 'node:path';
import schema from '../../host-setup-shared/src/contracts/customer-codex-existing-credential.schema.json';
import {parseFactoryJson,validateCustomerMacFactorySourceValue} from './customer-mac-factory-contract';
import {projectCustomerCodexOAuthCredential} from './customer-codex-oauth-projection';

const unavailable=()=>Error('Existing Codex login could not be reused');
export const customerCodexImportCancelled=()=>Error('Existing Codex login import cancelled');
export function customerExistingCodexFile(home:string):string {
  if(typeof home!=='string'||!path.isAbsolute(home)||path.resolve(home)!==home||/[\x00-\x1f\x7f]/.test(home))throw unavailable();
  return path.join(home,'.codex','auth.json');
}
/** Convert only the known official file shape. Claims supply a routing hint,
 * never account authority; the native caller validates the provider before save. */
export function envelopeFromCustomerCodexCredential(bytes:Buffer):Buffer {
  let envelope:Buffer|undefined;
  try{
    if(!Buffer.isBuffer(bytes)||!bytes.length||bytes.length>65536)throw unavailable();
    const value=parseFactoryJson(new TextDecoder('utf-8',{fatal:true}).decode(bytes)) as {tokens:Record<string,string|null>;last_refresh?:string|null};
    validateCustomerMacFactorySourceValue(value,schema);
    let accountId=value.tokens.account_id;
    if(!accountId){
      const parts=value.tokens.id_token!.split('.');if(parts.length!==3||parts.some(part=>!part||!/^[A-Za-z0-9_-]+$/.test(part)))throw unavailable();
      const claims=parseFactoryJson(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.from(parts[1],'base64url'))) as Record<string,unknown>;
      const auth=claims?.['https://api.openai.com/auth'];
      if(!auth||typeof auth!=='object'||Array.isArray(auth))throw unavailable();
      accountId=(auth as Record<string,string>).chatgpt_account_id;
    }
    envelope=Buffer.from(JSON.stringify({kind:'aglit-oauth-library-credential-v1',provider:'codex',auth:{
      type:'codex',id_token:value.tokens.id_token,access_token:value.tokens.access_token,refresh_token:value.tokens.refresh_token,account_id:accountId,
      ...(value.last_refresh?{last_refresh:value.last_refresh}:{}),
    }}));
    const projected=projectCustomerCodexOAuthCredential(envelope);projected.fill(0);return envelope;
  }catch{envelope?.fill(0);throw unavailable()}
}
/** Only the native picker result may call this. No renderer path, keychain
 * fallback, chmod, credential stdout, bookmark or write to the original file. */
export async function importApprovedCustomerCodexFile(options:Readonly<{home:string;file:string;signal:AbortSignal;assertOwner:()=>Promise<unknown>}>):Promise<Buffer>{
  let bytes:Buffer|undefined;let fd:number|undefined;
  try{
    await options.assertOwner();if(options.signal.aborted)throw customerCodexImportCancelled();
    const file=customerExistingCodexFile(options.home),directory=path.dirname(file),uid=process.getuid?.();
    if(process.platform!=='darwin'||options.file!==file||fs.realpathSync(options.home)!==options.home||fs.realpathSync(directory)!==directory)throw unavailable();
    const parent=fs.lstatSync(directory),before=fs.lstatSync(file);
    if(!parent.isDirectory()||parent.isSymbolicLink()||parent.uid!==uid||(parent.mode&0o022)||!before.isFile()||before.isSymbolicLink()||before.uid!==uid||before.nlink!==1||(before.mode&0o077)||before.size<1||before.size>65536||fs.realpathSync(file)!==file)throw unavailable();
    const stamp=(v:fs.Stats)=>[v.dev,v.ino,v.uid,v.mode,v.nlink,v.size,v.mtimeMs,v.ctimeMs].join(':');
    fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
    if(stamp(fs.fstatSync(fd))!==stamp(before))throw unavailable();
    bytes=Buffer.alloc(before.size);let offset=0;
    while(offset<bytes.length){const count=fs.readSync(fd,bytes,offset,bytes.length-offset,offset);if(!count)throw unavailable();offset+=count}
    if(bytes.length!==before.size||stamp(fs.fstatSync(fd))!==stamp(before)||stamp(fs.lstatSync(file))!==stamp(before)||stamp(fs.lstatSync(directory))!==stamp(parent)||fs.realpathSync(file)!==file)throw unavailable();
    await options.assertOwner();if(options.signal.aborted)throw customerCodexImportCancelled();
    return envelopeFromCustomerCodexCredential(bytes);
  }catch{if(options.signal.aborted)throw customerCodexImportCancelled();throw unavailable()}
  finally{bytes?.fill(0);if(fd!==undefined)fs.closeSync(fd)}
}

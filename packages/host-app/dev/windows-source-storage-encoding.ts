import fs from 'node:fs';
import path from 'node:path';
import {customerWindowsStorageRecord,parseCustomerWindowsStorageRecord} from '../../host-setup-shared/src/contracts/customer-windows-storage-record';

/** Read-only encoding selection, never profile/account/VM admission. The real
 * source Host still proves its native owner before reading or using any record. */
export function needsLegacyEncodingMigration(profile:string):boolean {
  if(!path.win32.isAbsolute(profile))throw Error('Original source profile required');
  if(!fs.existsSync(profile))return false;
  const directory=(file:string)=>{const stat=fs.lstatSync(file);if(!stat.isDirectory()||stat.isSymbolicLink()||fs.realpathSync.native(file)!==file)throw Error('Original source directory required');};
  directory(profile);
  const files=['customer-windows-setup-v1/choices.dpapi','customer-windows-setup-v1/computers.dpapi','customer-windows-openvmm-v1/guest-provisioning.dpapi'];
  const accounts=path.join(profile,'customer-windows-accounts-v1');
  if(fs.existsSync(accounts)){
    directory(accounts);const leaves=fs.readdirSync(accounts);
    if(leaves.length>256)throw Error('Bounded original account metadata required');
    for(const leaf of leaves)if(leaf==='codex-login.dpapi'||/^(?:index-)?[a-f0-9-]{36}\.dpapi$/.test(leaf))files.push('customer-windows-accounts-v1/'+leaf);
  }
  const prefix=Buffer.from(customerWindowsStorageRecord.prefix,'ascii');
  for(const relative of files){
    const file=path.join(profile,relative);if(!fs.existsSync(file))continue;
    directory(path.dirname(file));const stat=fs.lstatSync(file);
    if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||stat.size<1||stat.size>400*1024||fs.realpathSync.native(file)!==file)throw Error('Original bounded source record required');
    const bytes=fs.readFileSync(file);
    try{
      if(!bytes.subarray(0,prefix.length).equals(prefix))return true;
      const value=parseCustomerWindowsStorageRecord(JSON.parse(bytes.subarray(prefix.length).toString('utf8')));
      if(value.encoding!=='utf8')return true;
    }finally{bytes.fill(0);}
  }
  return false;
}

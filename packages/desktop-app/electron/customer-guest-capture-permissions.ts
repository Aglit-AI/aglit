import {admittedCustomerDevelopmentSource} from './customer-development-control';
import {miniComputerCliRuntime} from './mini-computer-environment';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {createHash} from 'node:crypto';
import type {CustomerMacGuestLocalOwner} from '../api/src/services/user/customer-guest-local-owner';

// sync-runtime-scripts.js verifies this pair before copying the source asset.
export const customerCapturePermissionSourceSha256 = '1a988df8b7e55df28993568349b3ef41c852d7ae88791ed1ba82a0cd893d1ac5';
const nodeKeys = ['dev','ino','uid','gid','mode','nlink','size','mtime_ns','ctime_ns'];
const stable = (st: fs.BigIntStats) => [st.dev,st.ino,st.uid,st.gid,st.mode,st.nlink,st.size,st.mtimeNs,st.ctimeNs].map(String);
const same = (a: unknown,b: unknown): boolean => {
  if(a===b)return true;
  if(!a||!b||typeof a!=='object'||typeof b!=='object'||Array.isArray(a)||Array.isArray(b))return false;
  const left=Object.keys(a).sort(),right=Object.keys(b).sort();
  return left.join(',')===right.join(',')&&left.every(k=>same((a as any)[k],(b as any)[k]));
};

/** Original selected worker only. Cached completion is a cheap custody read;
 * new helpers are installed by normal native setup. */
export async function ensureCustomerGuestCapturePermissions(deps: {
  profile:string; owner:Readonly<CustomerMacGuestLocalOwner>; workerPath:string;
  signal:AbortSignal; assertLive():Promise<void>;
}):Promise<void> {
  const home=os.homedir(),root=path.join(home,'Library/Application Support/Aglit Customer Guest');
  if(process.platform!=='darwin'||deps.profile!==path.join(root,'profile'))throw Error('Native capture setup scope required');
  const live=async()=>{if(deps.signal.aborted)throw Error('Native capture setup cancelled');await deps.assertLive();};
  await live();
  // A CLI-installed mini computer runs the ordinary Computer Use runtime. Host
  // setup grants that signed runtime directly (managed-macos-customer-cli-permissions.py)
  // and Screen Control reports its own readiness, so the packaged Desktop receipt,
  // consent helper and baseline Node checked below do not exist there.
  if(miniComputerCliRuntime){if(miniComputerCliRuntime.profile!==deps.profile)throw Error('Native capture setup scope required');return;}
  const development=admittedCustomerDevelopmentSource();
  if(development&&(development.guestUid!==deps.owner.guestUid||development.vmId!==deps.owner.vmId))throw Error('Original source permission owner required');
  development?.assertCurrent();
  const node=path.join(root,'Aglit AI.app/Contents/Resources/app.asar.unpacked/dist-electron/runtime/node');
  if(!path.isAbsolute(deps.workerPath)||path.basename(deps.workerPath)!=='customer-mac-guest-worker.js')throw Error('Held native worker required');
  const protectedFile=(file:string,uid:number,maximum:number,privateMode=false)=>{
    const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
    try{const st=fs.fstatSync(fd,{bigint:true});
      if(!st.isFile()||st.uid!==BigInt(uid)||st.nlink!==1n||(st.mode&0o022n)!==0n||privateMode&&(st.mode&0o777n)!==0o600n||
        st.size<1n||st.size>BigInt(maximum)||fs.realpathSync(file)!==file)throw Error('Protected capture setup file required');
      const bytes=fs.readFileSync(fd);
      if(stable(fs.fstatSync(fd,{bigint:true})).join(':')!==stable(st).join(':')||stable(fs.lstatSync(file,{bigint:true})).join(':')!==stable(st).join(':'))throw Error('Capture setup file changed');
      return bytes;
    }finally{fs.closeSync(fd);}
  };
  const fileIdentity=(file:string)=>{const st=fs.lstatSync(file,{bigint:true});
    if(!st.isFile()||st.isSymbolicLink()||st.uid!==BigInt(deps.owner.guestUid)||st.nlink!==1n||(st.mode&0o022n)!==0n||fs.realpathSync(file)!==file)throw Error('Canonical capture Node required');
    return Object.fromEntries(nodeKeys.map((key,i)=>[key,stable(st)[i]]));};
  const receiptFile=path.join(deps.profile,'native-capture-permissions-v1.json');
  const receipt=()=>{let bytes:Buffer;try{bytes=protectedFile(receiptFile,deps.owner.guestUid,8192,true)}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return null;throw error;}
    try{const value=JSON.parse(bytes.toString('utf8'));
      if(!value||!(Object.keys(value).sort().join(',')==='development,kind,node,owner,resolverSha256'&&value.kind==='customer-native-capture-permissions-v2')||!same(value.owner,deps.owner)||
        typeof value.resolverSha256!=='string'||!/^[a-f0-9]{64}$/.test(value.resolverSha256)||!value.node||Object.keys(value.node).sort().join(',')!==[...nodeKeys].sort().join(',')||
        Object.values(value.node).some(item=>typeof item!=='string'||!/^\d{1,24}$/.test(item)))throw Error('Original capture setup receipt required');
      if(value.development!==undefined&&value.development!==null){const extra=value.development;
        if(!extra||Object.keys(extra).sort().join(',')!=='bundleId,executable'||extra.bundleId!=='ai.aglit-dev.desktop'||!extra.executable||Object.keys(extra.executable).sort().join(',')!==[...nodeKeys].sort().join(',')||Object.values(extra.executable).some(item=>typeof item!=='string'||!/^\d{1,24}$/.test(item)))throw Error('Original development permission receipt required');
      }
      return value;
    }finally{bytes.fill(0);}
  };
  const helper='/Library/Application Support/Aglit AI/managed/native-capture-consent.py';
  const helperCurrent=()=>{try{
    for(const directory of ['/Library','/Library/Application Support','/Library/Application Support/Aglit AI',path.dirname(helper)]){
      const st=fs.lstatSync(directory);if(!st.isDirectory()||st.isSymbolicLink()||st.uid!==0||(st.mode&0o022)||fs.realpathSync(directory)!==directory)throw Error('Protected capture helper directory required');
    }
    const bytes=protectedFile(helper,0,200000);try{return createHash('sha256').update(bytes).digest('hex')===customerCapturePermissionSourceSha256}finally{bytes.fill(0)}
  }catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return false;throw error;}};
  const developmentExecutable=path.join(home,'Library/Application Support/Aglit Host Development/sources',deps.owner.vmId,'workspace/packages/desktop-app/.cache/dev-electron-dist/Aglit AI (Dev).app/Contents/MacOS/Electron');
  const cached=receipt();
  if(cached?.kind==='customer-native-capture-permissions-v2'&&cached.resolverSha256===customerCapturePermissionSourceSha256&&same(cached.node,fileIdentity(node))&&helperCurrent()){
    let unchanged=false;
    if(cached.development)try{unchanged=same(cached.development.executable,fileIdentity(developmentExecutable))}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
    else try{fs.lstatSync(developmentExecutable)}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')unchanged=true;else throw error;}
    // This only skips a completed setup; it grants no permission or source
    // authority. New/changed source identity still requires the crypto query.
    if(unchanged){await live();development?.assertCurrent();if(!same(receipt(),cached)||!same(fileIdentity(node),cached.node)||cached.development&&!same(fileIdentity(developmentExecutable),cached.development.executable)||!helperCurrent())throw Error('Capture setup custody changed');return;}
  }
  throw Error('Current native capture setup required; run setup for this computer');
}

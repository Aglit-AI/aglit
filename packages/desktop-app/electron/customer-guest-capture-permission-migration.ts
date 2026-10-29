import {admittedCustomerDevelopmentSource} from './customer-development-control';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {createHash} from 'node:crypto';
import {spawn} from 'node:child_process';
import type {CustomerMacGuestLocalOwner} from '../api/src/services/user/customer-guest-local-owner';

// sync-runtime-scripts.js verifies this pair before copying the source asset.
export const customerCapturePermissionSourceSha256 = 'a94b1db306d88823975f655241257c8aed818f78be1374f916681207b6d6b014';
const nodeKeys = ['dev','ino','uid','gid','mode','nlink','size','mtime_ns','ctime_ns'];
const stable = (st: fs.BigIntStats) => [st.dev,st.ino,st.uid,st.gid,st.mode,st.nlink,st.size,st.mtimeNs,st.ctimeNs].map(String);
const same = (a: unknown,b: unknown): boolean => {
  if(a===b)return true;
  if(!a||!b||typeof a!=='object'||typeof b!=='object'||Array.isArray(a)||Array.isArray(b))return false;
  const left=Object.keys(a).sort(),right=Object.keys(b).sort();
  return left.join(',')===right.join(',')&&left.every(k=>same((a as any)[k],(b as any)[k]));
};

/** Original selected worker only. Cached completion is a cheap custody read;
 * missing/older preparation runs only the exact setup Node AX/helper migration. */
export async function ensureCustomerGuestCapturePermissions(deps: {
  profile:string; owner:Readonly<CustomerMacGuestLocalOwner>; workerPath:string;
  signal:AbortSignal; assertLive():Promise<void>;
}):Promise<void> {
  const home=os.homedir(),root=path.join(home,'Library/Application Support/Aglit Customer Guest');
  if(process.platform!=='darwin'||deps.profile!==path.join(root,'profile'))throw Error('Native capture migration scope required');
  const live=async()=>{if(deps.signal.aborted)throw Error('Native capture migration cancelled');await deps.assertLive();};
  await live();
  const development=admittedCustomerDevelopmentSource();
  if(development&&(development.guestUid!==deps.owner.guestUid||development.vmId!==deps.owner.vmId))throw Error('Original source permission owner required');
  development?.assertCurrent();
  const node=path.join(root,'Aglit AI.app/Contents/Resources/app.asar.unpacked/dist-electron/runtime/node');
  const script=path.resolve(path.dirname(deps.workerPath),'../scripts/managed-macos-tcc.py');
  if(!path.isAbsolute(deps.workerPath)||path.basename(deps.workerPath)!=='customer-mac-guest-worker.js')throw Error('Held native worker required');
  const protectedFile=(file:string,uid:number,maximum:number,privateMode=false)=>{
    const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
    try{const st=fs.fstatSync(fd,{bigint:true});
      if(!st.isFile()||st.uid!==BigInt(uid)||st.nlink!==1n||(st.mode&0o022n)!==0n||privateMode&&(st.mode&0o777n)!==0o600n||
        st.size<1n||st.size>BigInt(maximum)||fs.realpathSync(file)!==file)throw Error('Protected capture migration file required');
      const bytes=fs.readFileSync(fd);
      if(stable(fs.fstatSync(fd,{bigint:true})).join(':')!==stable(st).join(':')||stable(fs.lstatSync(file,{bigint:true})).join(':')!==stable(st).join(':'))throw Error('Capture migration file changed');
      return bytes;
    }finally{fs.closeSync(fd);}
  };
  const fileIdentity=(file:string)=>{const st=fs.lstatSync(file,{bigint:true});
    if(!st.isFile()||st.isSymbolicLink()||st.uid!==BigInt(deps.owner.guestUid)||st.nlink!==1n||(st.mode&0o022n)!==0n||fs.realpathSync(file)!==file)throw Error('Canonical capture Node required');
    return Object.fromEntries(nodeKeys.map((key,i)=>[key,stable(st)[i]]));};
  const receiptFile=path.join(deps.profile,'native-capture-permissions-v1.json');
  const receipt=()=>{let bytes:Buffer;try{bytes=protectedFile(receiptFile,deps.owner.guestUid,8192,true)}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return null;throw error;}
    try{const value=JSON.parse(bytes.toString('utf8'));
      if(!value||!((Object.keys(value).sort().join(',')==='kind,node,owner,resolverSha256'&&value.kind==='customer-native-capture-permissions-v1')||(Object.keys(value).sort().join(',')==='development,kind,node,owner,resolverSha256'&&value.kind==='customer-native-capture-permissions-v2'))||!same(value.owner,deps.owner)||
        typeof value.resolverSha256!=='string'||!/^[a-f0-9]{64}$/.test(value.resolverSha256)||!value.node||Object.keys(value.node).sort().join(',')!==[...nodeKeys].sort().join(',')||
        Object.values(value.node).some(item=>typeof item!=='string'||!/^\d{1,24}$/.test(item)))throw Error('Original capture migration receipt required');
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
  const source=protectedFile(script,deps.owner.guestUid,200000);
  try{
    if(createHash('sha256').update(source).digest('hex')!==customerCapturePermissionSourceSha256)throw Error('Admitted capture migration source required');
    const execute=async(mode:'--customer-capture-scope'|'--customer-capture-upgrade'|'--customer-capture-upgrade-development')=>{
    const python="import sys; _customer_admitted_source=sys.stdin.buffer.read(200001); __file__='managed-macos-tcc.py'; sys.argv=[__file__,"+JSON.stringify(mode)+"]; exec(compile(_customer_admitted_source,__file__,'exec'))";
    const launcher="const {spawn}=require('node:child_process');const c=spawn('/usr/bin/python3',['-I','-B','-c',"+JSON.stringify(python)+"],{stdio:['pipe','inherit','inherit'],env:{HOME:require('node:os').userInfo().homedir,PATH:'/usr/bin:/bin:/usr/sbin:/sbin'}});process.stdin.pipe(c.stdin);c.stdin.on('error',()=>{});for(const s of ['SIGTERM','SIGINT','SIGHUP'])process.on(s,()=>c.kill('SIGTERM'));c.once('error',()=>{process.exitCode=1;process.stdin.destroy()});c.once('close',n=>{process.exitCode=n===0?0:1;process.stdin.destroy()});";
    return await new Promise<any>((resolve,reject)=>{
      const child=spawn(node,['-e',launcher],{env:{HOME:home,PATH:'/usr/bin:/bin:/usr/sbin:/sbin'},stdio:'pipe',detached:true,windowsHide:true});
      let output='',failed=false,closed=false,killTimer:ReturnType<typeof setTimeout>|undefined;
      const stop=()=>{failed=true;if(!closed&&child.pid)try{process.kill(-child.pid,'SIGTERM')}catch{}killTimer??=setTimeout(()=>{if(!closed&&child.pid)try{process.kill(-child.pid,'SIGKILL')}catch{}},2000);};
      const timer=setTimeout(stop,35000);const abort=()=>stop();deps.signal.addEventListener('abort',abort,{once:true});
      child.stdout.on('data',b=>{output+=b;if(output.length>4096)stop()});child.stderr.on('data',()=>{});child.stdin.on('error',stop);child.once('error',()=>{failed=true});
      child.once('close',code=>{closed=true;clearTimeout(timer);clearTimeout(killTimer);deps.signal.removeEventListener('abort',abort);
        let value:any;try{value=JSON.parse(output)}catch{}
        if(failed||code!==0||!value||value.success!==true)reject(Error('Native capture permission helper failed'));
        else resolve(value);});
      child.stdin.end(source);if(deps.signal.aborted)stop();
    });
    };
    // Scope comes from held admitted Python, which independently verifies the
    // enrolled owner, original Node ancestry and live signed Dev executable.
    // An Electron process-local capability is not expected in this Node worker.
    const inspected=await execute('--customer-capture-scope');
    if(Object.keys(inspected).sort().join(',')!=='development,mode,success'||inspected.mode!=='customer-capture-scope')throw Error('Native capture scope unavailable');
    const developmentScope=inspected.development;
    if(developmentScope!==null&&(!developmentScope||Object.keys(developmentScope).sort().join(',')!=='bundleId,executable'||developmentScope.bundleId!=='ai.aglit-dev.desktop'||!developmentScope.executable||Object.keys(developmentScope.executable).sort().join(',')!==[...nodeKeys].sort().join(',')||Object.values(developmentScope.executable).some(item=>typeof item!=='string'||!/^\d{1,24}$/.test(item))))throw Error('Original development permission scope required');
    const expected=()=>{
      development?.assertCurrent();
      if(developmentScope&&!same(fileIdentity(path.join(home,'Library/Application Support/Aglit Host Development/sources',deps.owner.vmId,'workspace/packages/desktop-app/.cache/dev-electron-dist/Aglit AI (Dev).app/Contents/MacOS/Electron')),developmentScope.executable))throw Error('Original development permission image changed');
      return {kind:'customer-native-capture-permissions-v2',owner:deps.owner,resolverSha256:customerCapturePermissionSourceSha256,node:fileIdentity(node),development:developmentScope};
    };
    const original=expected(),saved=receipt();
    if(same(saved,original)&&helperCurrent()){await live();if(!same(expected(),original)||!same(receipt(),original))throw Error('Capture migration custody changed');return;}

    await live();if(!same(expected(),original)||!same(receipt(),saved))throw Error('Capture migration custody changed');
    // Stream held admitted bytes, never reopen a path as executable Python.
    const migrated=await execute(developmentScope?'--customer-capture-upgrade-development':'--customer-capture-upgrade');
    if(Object.keys(migrated).sort().join(',')!=='changed,mode,success'||migrated.mode!=='customer-capture-upgrade'||migrated.changed!==true)throw Error('Native capture permission migration failed');
    await live();if(!same(expected(),original)||!same(receipt(),original)||!helperCurrent())throw Error('Native capture migration completion unavailable');
  }finally{source.fill(0);}
}

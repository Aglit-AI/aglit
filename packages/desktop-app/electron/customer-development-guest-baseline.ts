// A signed local-development resource is never a public release/catalog entry.
import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {app} from 'electron';
import {customerMacStoreMode,customerHostConfiguredProfile} from '../../host-app/electron/customer-host-package';
import {isCustomerHostRuntime} from '../../host-app/electron/customer-host-runtime';
import {parseCustomerGuestBaseline,type NativeCustomerGuestBaseline} from '../../host-setup-shared/src/contracts/customer-guest-baseline-contract';
import {parseCustomerDevelopmentGuestBaseline,type CustomerDevelopmentGuestBaseline} from '../../host-setup-shared/src/contracts/customer-development-guest-baseline';
const descriptorName='customer-development-guest-baseline.json',archiveName='customer-development-guest-runtime.zip';
const denied=()=>Error('Signed Mac development profile guest baseline required');
const stamp=(s:fs.BigIntStats)=>[s.dev,s.ino,s.uid,s.mode,s.nlink,s.size,s.mtimeNs,s.ctimeNs].join(':');
let publisher:{executable:string;stamp:string;bundle:string;bundleStamp:string;baseline:string;archiveStamp:string}|undefined;
function privateResource(file:string,max:number){
  const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
  try{const before=fs.fstatSync(fd,{bigint:true});if(!before.isFile()||before.nlink!==1n||![0n,BigInt(process.getuid!())].includes(before.uid)||(before.mode&0o022n)||before.size<1||before.size>max||fs.realpathSync(file)!==file)throw denied();
    const assertCurrent=()=>{if(stamp(fs.fstatSync(fd,{bigint:true}))!==stamp(before)||stamp(fs.lstatSync(file,{bigint:true}))!==stamp(before))throw denied();};assertCurrent();return{fd,bytes:Number(before.size),assertCurrent,close:()=>fs.closeSync(fd)};
  }catch(error){fs.closeSync(fd);throw error;}
}
function assertProfile(baseline:CustomerDevelopmentGuestBaseline){
  const selectors=process.argv.filter(value=>value.startsWith('--aglit-mac-development-profile'));
  const expected=path.join(app.getPath('appData'),'Aglit Customer Host','Development Profiles',baseline.developmentProfileId);
  if(!app.isPackaged||!customerMacStoreMode()||!isCustomerHostRuntime()||selectors.length!==1||selectors[0]!=='--aglit-mac-development-profile='+baseline.developmentProfileId||customerHostConfiguredProfile()!==expected||app.getPath('userData')!==expected)throw denied();
  const bundle=path.dirname(path.dirname(process.resourcesPath)),executable=process.execPath;
  if(!bundle.endsWith('.app')||path.dirname(executable)!==path.join(bundle,'Contents/MacOS'))throw denied();
  const executableStamp=stamp(fs.lstatSync(executable,{bigint:true})),bundleStamp=stamp(fs.lstatSync(bundle,{bigint:true}));
  const baselineBinding=JSON.stringify(baseline,Object.keys(baseline).sort()),archiveStamp=stamp(fs.lstatSync(path.join(process.resourcesPath,archiveName),{bigint:true}));
  if(!publisher||publisher.executable!==executable||publisher.stamp!==executableStamp||publisher.bundle!==bundle||publisher.bundleStamp!==bundleStamp||publisher.baseline!==baselineBinding||publisher.archiveStamp!==archiveStamp){
    const options={stdio:['ignore','pipe','pipe'] as ['ignore','pipe','pipe'],timeout:30000,maxBuffer:8192,env:{PATH:'/usr/bin:/bin:/usr/sbin:/sbin'}};
    try{execFileSync('/usr/bin/codesign',['--verify','--deep','--strict',bundle],options);
      execFileSync('/usr/bin/codesign',['--verify','--strict','-R','=anchor apple generic and identifier "ai.aglit.mobile" and certificate leaf[subject.OU] = "JXF6MR68Q8" and certificate leaf[field.1.2.840.113635.100.6.1.2] exists and entitlement["com.apple.security.app-sandbox"] exists',executable],options);
    }catch{throw denied();}
    if(stamp(fs.lstatSync(executable,{bigint:true}))!==executableStamp||stamp(fs.lstatSync(bundle,{bigint:true}))!==bundleStamp||stamp(fs.lstatSync(path.join(process.resourcesPath,archiveName),{bigint:true}))!==archiveStamp)throw denied();
    publisher={executable,stamp:executableStamp,bundle,bundleStamp,baseline:baselineBinding,archiveStamp};
  }
}
export function installedCustomerDevelopmentGuestBaseline():CustomerDevelopmentGuestBaseline|undefined {
  const file=path.join(process.resourcesPath,descriptorName);
  try{fs.lstatSync(file)}catch(error){
    if((error as NodeJS.ErrnoException).code==='ENOENT'){
      try{fs.lstatSync(path.join(process.resourcesPath,archiveName))}catch(archiveError){if((archiveError as NodeJS.ErrnoException).code==='ENOENT')return;throw denied();}
    }
    throw denied();
  }
  const held=privateResource(file,16384);
  try{const bytes=fs.readFileSync(held.fd);let baseline:CustomerDevelopmentGuestBaseline;
    try{baseline=parseCustomerDevelopmentGuestBaseline(JSON.parse(bytes.toString('utf8')))}finally{bytes.fill(0)}
    assertProfile(baseline);held.assertCurrent();return baseline;
  }finally{held.close();}
}
export function admittedCustomerGuestBaseline(value:unknown):NativeCustomerGuestBaseline {
  if(value&&typeof value==='object'&&'kind'in value&&value.kind==='aglit-local-development-guest-baseline-v1'){
    const current=installedCustomerDevelopmentGuestBaseline(),original=parseCustomerDevelopmentGuestBaseline(value);
    if(!current||JSON.stringify(current,Object.keys(current).sort())!==JSON.stringify(original,Object.keys(original).sort()))throw denied();return current;
  }
  return parseCustomerGuestBaseline(value);
}
export function openCustomerDevelopmentGuestArchive(baseline:CustomerDevelopmentGuestBaseline){
  admittedCustomerGuestBaseline(baseline);const held=privateResource(path.join(process.resourcesPath,archiveName),2147483648);
  try{if(held.bytes!==baseline.bytes)throw denied();held.assertCurrent();return{...held,verifyPublisher:async()=>{admittedCustomerGuestBaseline(baseline);held.assertCurrent();}};}catch(error){held.close();throw error;}
}

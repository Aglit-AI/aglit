import {app} from 'electron';
// Generated from the product's read-only custody path by the development compiler.
// @ts-ignore Development-only virtual source module.
import canaryDiagnostic from 'aglit-windows-canary-diagnostic-source';
import fs from 'node:fs';
import path from 'node:path';
import {hostDevelopmentRoot} from './profile';
import {isPrivateCustomerProfile} from '../../desktop-app/electron/customer-host-package';
import {parseCustomerWindowsDevelopmentGuestBaseline} from '../../host-setup-shared/src/contracts/customer-windows-guest-baseline-contract';
import {customerWindowsCodexRelease} from '../../host-setup-shared/src/contracts/customer-native-public-assets';
import type {CustomerWindowsDevelopmentApplication} from '../../desktop-app/electron/customer-windows-guest-runtime';

/** Content-addressed private development software. Existing guests keep their identity. */
export function developmentWindowsApplication(assertOwner:()=>void):CustomerWindowsDevelopmentApplication|undefined {
 const root=path.join(hostDevelopmentRoot(),'development-application-v1');
 if(!fs.existsSync(root))return;
 const live=()=>{assertOwner();if(app.isPackaged||process.env.NODE_ENV!=='development'||!isPrivateCustomerProfile(root))throw Error('Original private development application required');};
 const readJson=(file:string,limit:number)=>{
  const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
  const stamp=(s:fs.Stats)=>[s.dev,s.ino,s.nlink,s.size,s.mtimeMs,s.ctimeMs].join(':');
  try{const before=fs.fstatSync(fd);if(!before.isFile()||before.nlink!==1||before.size<1||before.size>limit||fs.realpathSync(file)!==file||fs.lstatSync(file).isSymbolicLink())throw Error('Immutable development descriptor required');
   const value=JSON.parse(fs.readFileSync(fd,'utf8'));if(stamp(before)!==stamp(fs.fstatSync(fd))||stamp(before)!==stamp(fs.lstatSync(file)))throw Error('Development descriptor changed');return value;
  }finally{fs.closeSync(fd);}
 };
 const at=(directory:string)=>{live();if(!isPrivateCustomerProfile(directory))throw Error('Private development build required');return Object.freeze({baseline:parseCustomerWindowsDevelopmentGuestBaseline(readJson(path.join(directory,'baseline.json'),3*1024**2)),archivePath:path.join(directory,'application.zip')});};
 const forSource=(source:string)=>{
  live();if(!/^[a-f0-9]{40}$/.test(source))throw Error('Closed development source required');
  if(fs.existsSync(path.join(root,'baseline.json'))){const legacy=at(root);if(legacy.baseline.sourceCommit===source)return legacy.baseline;}
  const directory=path.join(root,'builds',source);if(!fs.existsSync(directory))return;
  const value=at(directory);if(value.baseline.sourceCommit!==source)throw Error('Original development source required');return value.baseline;
 };
 const current=(()=>{
  live();const pointer=path.join(root,'current.json');if(!fs.existsSync(pointer))return at(root);
  const selected=readJson(pointer,1024);if(!selected||Object.keys(selected).sort().join(',')!=='kind,sourceCommit'||selected.kind!=='aglit-local-development-build-v1'||!/^[a-f0-9]{40}$/.test(selected.sourceCommit))throw Error('Closed development build selection required');
  const value=at(path.join(root,'builds',selected.sourceCommit));if(value.baseline.sourceCommit!==selected.sourceCommit)throw Error('Original development build required');return value;
 }) as CustomerWindowsDevelopmentApplication;
 current.baselineForSource=forSource;
 current.canaryDiagnostic=()=>canaryDiagnostic;
 current.archiveRetirementCandidates=()=>{
  live();const builds=path.join(root,'builds');if(!fs.existsSync(builds))return [];
  const sources=fs.readdirSync(builds).filter(source=>/^[a-f0-9]{40}$/.test(source));
  if(sources.length>64)throw Error('Bounded development archive inventory required');
  return sources.map(source=>{const baseline=forSource(source)!;return {sourceCommit:source,sha256:baseline.sha256,bytes:baseline.bytes};});
 };
 current.codexPackagePath=()=>{live();const file=path.resolve(hostDevelopmentRoot(),'..','resources','codex-'+customerWindowsCodexRelease.sha256+'.msix');return fs.existsSync(file)?file:undefined;};
 return current;
}

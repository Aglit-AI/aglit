import {app} from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import {isPrivateCustomerProfile} from './customer-host-package';
import {parseCustomerWindowsDevelopmentGuestBaseline} from '../../host-setup-shared/src/contracts/customer-windows-guest-baseline-contract';
import type {CustomerWindowsDevelopmentApplication} from './customer-windows-guest-runtime';

/** Desktop Dev guest software from the published npm runtime
 * (scripts/dev/prepare-windows-npm-guest.cjs). GitHub releases are retired. */
export function windowsNpmGuestStore():string { return path.join(app.getPath('userData'),'windows-guest-runtime-v1'); }

export function windowsNpmGuestApplication(assertOwner:()=>void):CustomerWindowsDevelopmentApplication|undefined {
 if(process.platform!=='win32'||app.isPackaged||process.env.NODE_ENV!=='development')return;
 const root=windowsNpmGuestStore();
 if(!fs.existsSync(path.join(root,'current.json')))return;
 const live=()=>{assertOwner();if(app.isPackaged||process.env.NODE_ENV!=='development'||!isPrivateCustomerProfile(root))throw Error('Private npm guest store required');};
 const readJson=(file:string,limit:number)=>{
  const st=fs.lstatSync(file);
  if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||st.size<1||st.size>limit)throw Error('Immutable npm guest descriptor required');
  return JSON.parse(fs.readFileSync(file,'utf8'));
 };
 const at=(source:string)=>{
  if(!/^[a-f0-9]{40}$/.test(source))throw Error('Closed npm guest source required');
  const directory=path.join(root,'builds',source);
  const baseline=parseCustomerWindowsDevelopmentGuestBaseline(readJson(path.join(directory,'baseline.json'),3*1024**2));
  if(baseline.sourceCommit!==source)throw Error('Original npm guest build required');
  const archivePath=path.join(directory,'application.zip');
  if(fs.statSync(archivePath).size!==baseline.bytes)throw Error('npm guest archive differs from its baseline');
  return Object.freeze({baseline,archivePath});
 };
 const current=(()=>{
  live();const selected=readJson(path.join(root,'current.json'),1024);
  if(!selected||Object.keys(selected).sort().join(',')!=='kind,sourceCommit'||selected.kind!=='aglit-local-development-build-v1')throw Error('Closed npm guest selection required');
  return at(selected.sourceCommit);
 }) as CustomerWindowsDevelopmentApplication;
 current.baselineForSource=source=>{live();return fs.existsSync(path.join(root,'builds',source))?at(source).baseline:undefined;};
 return current;
}

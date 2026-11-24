import fs from 'node:fs';
import path from 'node:path';
import {type App} from 'electron';
import {parseReceipt,publicReleaseUrl,type ReleaseReceipt} from '../../../scripts/deploy/github-package-contract.cjs';
import {prepareHostGeneration} from './customer-host-generation-archive';
import {handoffHostGeneration} from './customer-host-generation-handoff';
import {admitGeneration,currentGeneration,generationCanonical,generationDirectoryFor,generationHash,generationPrivateRead,generationRead} from './customer-host-generation-native';
import {hostGenerationDenied,parseHostGenerationReady,parseHostGenerationTicket} from './customer-host-generation-contract';
import type {HostGenerationTicket,HostGenerationReady,HostGenerationSession,HostConsoleAccount} from './customer-host-generation-contract';

/** Public updates always use an admitted side-by-side generation. The old
 * stop-first native installer is deliberately never an automatic fallback. */
export async function applyPublicHostRelease(deps:{
  app:App;profile:string;resourcesPath:string;installedVersion:string;mode:HostGenerationTicket['mode'];
  assertOwner():Promise<void>;identity():Promise<string>;account():Promise<HostConsoleAccount>;session(requestId:string,capability:string,account:HostConsoleAccount):Promise<HostGenerationSession>;beforeCommit?():Promise<void>;prepareNative?(ticket:HostGenerationTicket):Promise<void>;commitNative?(ticket:HostGenerationTicket,ready:HostGenerationReady):Promise<void>;assertTransferred?():Promise<void>;reserve():()=>void;retire():Promise<void>;
},update:{receipt:ReleaseReceipt;file:string;repository:string}):Promise<'applying'|'unsupported'>{
  await deps.assertOwner();
  const receipt=parseReceipt(update.receipt),repository=publicReleaseUrl('host-app',update.repository);
  // Unsigned Windows artifacts cannot establish native publisher continuity.
  if(process.platform==='win32'&&(!receipt.publisher||receipt.windowsSigningPolicy))return'unsupported';
  if(receipt.package!=='host-app'||receipt.platform!==(process.platform==='darwin'?'mac':process.platform==='win32'?'win':'')||!/^\d+\.\d+\.\d+$/.test(deps.installedVersion))throw hostGenerationDenied();
  const next=receipt.version.split('.').map(Number),current=deps.installedVersion.split('.').map(Number);
  if((next.map((value,index)=>value-current[index]).find(value=>value!==0)??0)<=0)throw hostGenerationDenied();
  const root=path.join(deps.profile,repository.endsWith('-canary')?'public-host-updates-canary':'public-host-updates'),directory=path.join(root,'v'+receipt.version),asset=receipt.assets.find(row=>row.name.endsWith('.zip'));
  if(!asset||generationCanonical(path.dirname(update.file))!==generationCanonical(directory)||path.basename(update.file)!==asset.name||generationCanonical(fs.realpathSync(directory))!==generationCanonical(directory))throw hostGenerationDenied();
  const cached=parseReceipt(JSON.parse(generationRead(path.join(directory,'github-release-'+receipt.platform+'.json')).toString('utf8')));
  if(JSON.stringify(cached)!==JSON.stringify(receipt))throw hostGenerationDenied();
  const pending=path.join(deps.profile,'host-generation-pending.json');
  if(fs.existsSync(pending)){
    const prior=parseHostGenerationTicket(JSON.parse(generationPrivateRead(pending).toString('utf8'))),active=currentGeneration(deps.profile)?.value;
    const entry=JSON.parse(generationRead(path.join(deps.resourcesPath,'customer-host-entry.json'),16384).toString('utf8'));
    if(!active||active.sourceCommit!==entry.sourceCommit||active.version!==deps.installedVersion||prior.requestId!==active.requestId||prior.sourceCommit!==active.sourceCommit||prior.receiptSha256!==active.receiptSha256||prior.resourcesSha256!==active.resourcesSha256||prior.identitySha256!==active.identitySha256||prior.accountSha256!==active.accountSha256||prior.accountState!==active.accountState)throw hostGenerationDenied();
    const proof=parseHostGenerationReady(JSON.parse(generationRead(path.join(generationDirectoryFor(deps.profile,active.sourceCommit),'active-'+active.requestId+'.json'),16384).toString('utf8')));
    if(proof.kind!==(active.kind==='aglit-host-generation-current-v2'?'aglit-host-generation-ready-v2':'aglit-host-generation-ready-v1')||prior.kind!==(active.kind==='aglit-host-generation-current-v2'?'aglit-host-generation-ticket-v2':'aglit-host-generation-ticket-v1')||proof.phase!=='active'||proof.requestId!==active.requestId||proof.sourceCommit!==active.sourceCommit||proof.receiptSha256!==active.receiptSha256||proof.resourcesSha256!==active.resourcesSha256||proof.identitySha256!==active.identitySha256||proof.accountSha256!==active.accountSha256||proof.accountState!==active.accountState||proof.pid!==active.pid||proof.birth!==active.birth||proof.capability!==prior.capability)throw hostGenerationDenied();
    // This archives an already-proved historical activation. A legitimate cold
    // boot changes runtime identity; it never rewrites that original proof.
    await admitGeneration(deps.profile,active.sourceCommit,active.receiptSha256,active.resourcesSha256);
    fs.renameSync(pending,path.join(generationDirectoryFor(deps.profile,active.sourceCommit),'completed-'+active.requestId+'.json'));
  }
  const resourcesSha256=await prepareHostGeneration(deps.profile,receipt,update.file);await deps.assertOwner();
  return handoffHostGeneration({...deps,sourceCommit:receipt.sourceCommit,version:receipt.version,receiptSha256:generationHash(JSON.stringify(receipt)),resourcesSha256});
}

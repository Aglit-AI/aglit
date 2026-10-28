import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import type {ComputerSetupResources} from '../../host-setup-shared/src/contracts/customer-computer-resources';
import type {NativeCustomerGuestCustody,NativeCustomerGuestEnrollment} from './customer-mac-guest-authority';
import type {CustomerMacGuestCustodyDependencies,CustomerMacGuestCustody} from './customer-mac-guest-custody';
import recordSchema from '../../host-setup-shared/src/contracts/customer-mac-store-guest.schema.json';
import {validateCustomerMacFactorySourceValue} from './customer-mac-factory-contract';
import {CustomerMacStoreConsumer,type MacStoreGuestRecord} from './customer-mac-store-consumer';
import {customerMacVendorImage} from './customer-mac-vendor-contract';
import {isAdmittedCustomerMacStoreRuntime,type AdmittedMacStoreRuntime} from './customer-mac-store-runtime';
import {sameLocalOsIdentity,sameLocalOsSession,type CustomerLocalOsPrincipal} from './customer-local-os-owner';
import {approvedBaseline,parseCatalog} from '../../host-setup-shared/src/contracts/customer-mac-store-baseline-catalog.cjs';
import baselineCatalog from '../../host-setup-shared/src/contracts/customer-mac-store-baseline-catalog.json';
import {parseCustomerGuestBaseline,type NativeCustomerGuestBaseline as CustomerGuestBaseline} from '../../host-setup-shared/src/contracts/customer-guest-baseline-contract';
import {acquireCustomerGuestBaseline,recoverCustomerGuestBaseline,installedCustomerGuestBaseline} from './customer-guest-baseline';
import {installCustomerGuestApp,resumeCustomerGuestApp,customerGuestSshOptions,runCustomerGuestCommand,type CustomerGuestArtifact} from './customer-mac-guest-provisioning';
import {customerMacGuestAwakeCommand} from './customer-mac-guest-awake';
import {readCustomerMacStoreEnrollment,stableCustomerMacStoreEnrollment} from './customer-mac-store-enrollment';
import {admittedCustomerGuestBaseline} from './customer-development-guest-baseline';
const denied=()=>Error('Original sandboxed mini computer custody required');
/** App Store custody owns an actual container VM and the original enrolled SSH
 * transport. It does not adapt Developer ID host/launchd or update capabilities. */
export class CustomerMacStoreCustody implements NativeCustomerGuestCustody {
  private closed=false;private readonly cancellation=new AbortController();
  private readonly consumer:CustomerMacStoreConsumer;
  private issued?:{record:Readonly<MacStoreGuestRecord>;enrollment:Readonly<NativeCustomerGuestEnrollment>};
  private readonly subscriptions=new Set<{enrollment:Readonly<NativeCustomerGuestEnrollment>;revoke:()=>void}>();
  private readonly transports=new Map<string,{close():Promise<void>}>();
  private readonly configurations=new Map<string,{state:'installed'|'bootstrapping'|'waiting-for-login'|'ready'|'error';agentId?:string}>();
  private progress?:{vmId:string;phase:string;downloadedBytes?:number};private creating=false;
  private issuing?:Promise<Readonly<NativeCustomerGuestEnrollment>>;
  private artifactStamp?:string;private artifactReference?:string;
  constructor(private readonly deps:CustomerMacGuestCustodyDependencies&{configurationReady():Promise<boolean>;configurationComplete(enrollment:Readonly<NativeCustomerGuestEnrollment>):Promise<boolean>},private readonly admission:Readonly<AdmittedMacStoreRuntime>){
    if(!isAdmittedCustomerMacStoreRuntime(admission))throw denied();
    this.consumer=new CustomerMacStoreConsumer({storage:deps.storage,admission,signal:this.cancellation.signal,
      owner:deps.localPrincipal,assertRuntime:()=>this.live(),progress:value=>{this.progress=value;deps.onProgress?.(value)}});
  }
  private live(){this.deps.assertRuntime();if(this.closed||this.cancellation.signal.aborted||!isAdmittedCustomerMacStoreRuntime(this.admission))throw denied()}
  private async record(){this.live();const record=await this.consumer.current();if(!record||record.state!=='enrolled')throw denied();return record}
  private async artifact(record:Readonly<MacStoreGuestRecord>):Promise<CustomerGuestArtifact>{
    const baseline=installedCustomerGuestBaseline(),baselineSha256=createHash('sha256').update(JSON.stringify(baseline,Object.keys(baseline).sort())).digest('hex');
    const root=path.join(this.deps.profile,'store-guest-publisher');await fs.promises.mkdir(root,{recursive:true,mode:0o700});
    const st=await fs.promises.lstat(root);if(!st.isDirectory()||st.isSymbolicLink()||st.uid!==process.getuid?.()||(st.mode&0o077)||await fs.promises.realpath(root)!==root)throw denied();
    let previous=await this.deps.storage.get<unknown>('customer-mac-store-guest-v1','guest-artifact');
    if(baseline.kind==='aglit-local-development-guest-baseline-v1'&&previous!=null){
      validateCustomerMacFactorySourceValue(previous,recordSchema.$defs.artifact);
      const selected=previous as {owner:CustomerLocalOsPrincipal;baselineSha256:string};
      if(!sameLocalOsIdentity(selected.owner,record.owner))throw denied();
      // Recover a candidate selected by an interrupted development update.
      // Ordinary reopen keeps the original installed app and VM.
      if(selected.baselineSha256!==baselineSha256){
        const original=await this.deps.storage.get<unknown>('customer-mac-store-guest-v1','development-previous:'+selected.baselineSha256);
        validateCustomerMacFactorySourceValue(original,recordSchema.$defs.artifact);
        const saved=original as {owner:CustomerLocalOsPrincipal;baselineSha256:string;nativeBaseline:CustomerGuestBaseline};
        if(!sameLocalOsIdentity(saved.owner,record.owner)||saved.baselineSha256!==baselineSha256)throw denied();
        admittedCustomerGuestBaseline(saved.nativeBaseline);await this.consumer.assertLive(record);
        if(JSON.stringify(await this.deps.storage.get('customer-mac-store-guest-v1','guest-artifact'))!==JSON.stringify(previous))throw denied();
        await this.deps.storage.put('customer-mac-store-guest-v1','guest-artifact',original);previous=original;
      }
    }
    if(previous!=null){
      validateCustomerMacFactorySourceValue(previous,recordSchema.$defs.artifact);
      const saved=previous as {owner:CustomerLocalOsPrincipal;basename:string;baselineSha256:string;nativeBaseline?:CustomerGuestBaseline};
      if(!sameLocalOsIdentity(saved.owner,record.owner))throw denied();
      const original=baseline.kind==='aglit-local-development-guest-baseline-v1'?admittedCustomerGuestBaseline(saved.nativeBaseline):approvedBaseline(saved.nativeBaseline??baseline,baseline,parseCustomerGuestBaseline);
      if(baseline.kind==='aglit-local-development-guest-baseline-v1'&&original.kind!=='aglit-local-development-guest-baseline-v1')throw denied();
      if(!['aglit-customer-native-guest-archive-v2','aglit-local-development-guest-baseline-v1'].includes(original.kind)||createHash('sha256').update(JSON.stringify(original,Object.keys(original).sort())).digest('hex')!==saved.baselineSha256)
        throw Error('Original guest publisher metadata is unavailable; existing files are preserved');
      this.artifactReference=JSON.stringify(previous);
      return Object.freeze({file:path.join(root,saved.basename),sha256:original.sha256,nativeBaseline:original});
    }
    if(baseline.kind==='aglit-local-development-guest-baseline-v1')admittedCustomerGuestBaseline(baseline);else approvedBaseline(baseline,baseline,parseCustomerGuestBaseline);
    const allowed=baseline.kind==='aglit-local-development-guest-baseline-v1'?[baseline]:parseCatalog(baselineCatalog,parseCustomerGuestBaseline).baselines;
    const recovered=await recoverCustomerGuestBaseline(root,allowed,()=>this.consumer.assertLive(record),this.cancellation.signal);
    const artifact=recovered??await acquireCustomerGuestBaseline(root,()=>this.consumer.assertLive(record),this.cancellation.signal);
    const admitted=artifact.nativeBaseline;
    if(!admitted||!['aglit-customer-native-guest-archive-v2','aglit-local-development-guest-baseline-v1'].includes(admitted.kind)||artifact.sha256!==admitted.sha256||
      (!recovered&&JSON.stringify(admitted)!==JSON.stringify(baseline)))throw denied();
    const reference={kind:'customer-mac-store-guest-artifact-v1',owner:record.owner,basename:path.basename(artifact.file),
      baselineSha256:createHash('sha256').update(JSON.stringify(admitted,Object.keys(admitted).sort())).digest('hex'),nativeBaseline:admitted};
    validateCustomerMacFactorySourceValue(reference,recordSchema.$defs.artifact);await this.consumer.assertLive(record);
    if(JSON.stringify(installedCustomerGuestBaseline())!==JSON.stringify(baseline)||await this.deps.storage.get('customer-mac-store-guest-v1','guest-artifact')!=null)throw denied();
    await this.deps.storage.put('customer-mac-store-guest-v1','guest-artifact',reference);this.artifactReference=JSON.stringify(reference);return artifact;
  }
  async create(resources?:ComputerSetupResources){this.live();if(this.creating)throw denied();this.creating=true;this.progress=undefined;
    try{return await this.consumer.create(resources)}finally{this.creating=false}}
  async current():ReturnType<CustomerMacGuestCustody['current']>{
    this.live();const record=await this.consumer.current();if(!record)return{state:'new',setupMethod:'vendor',imageDigest:customerMacVendorImage.digest};
    return{state:this.creating?'creating':record.state==='enrolled'?'enrolled':'setup',vmId:record.vmId,setupMethod:'vendor',imageDigest:record.imageDigest,
      ...(this.creating&&this.progress?this.progress:{}),...(!this.creating&&record.state==='interrupted'?{phase:'Setup was interrupted. Your mini computer is preserved.'}:{}),
      manuallyStopped:record.manuallyStopped,renewalRequired:!this.issued,
      ...(this.issued?{configuration:this.configurations.get(this.issued.enrollment.revision)}:{})};
  }
  async resolve(vmId:string):Promise<Readonly<NativeCustomerGuestEnrollment>>{
    if(!this.issued||this.issued.record.vmId!==vmId)throw denied();await this.assertLive(this.issued.enrollment);return this.issued.enrollment;
  }
  private async activate():Promise<Readonly<NativeCustomerGuestEnrollment>>{
    let record=await this.record();await this.consumer.start(record);record=await this.record();
    if(this.issued){await this.assertLive(this.issued.enrollment);return this.issued.enrollment}
    if(this.issuing)return this.issuing;
    const pending=(async()=>{const owner=await this.deps.localPrincipal();await this.consumer.assertLive(record,owner);
      const live=async()=>{this.live();await this.consumer.assertLive(record,owner);};
      const options=this.consumer.options(record),guestIp=await this.consumer.privateAddress(record,this.cancellation.signal);
      const stable=await stableCustomerMacStoreEnrollment({record,storage:this.deps.storage,assertLive:live,
        observe:async()=>readCustomerMacStoreEnrollment({options,
          guestIp,guestUuid:record.bootstrapReceipt!.actualGuestUuid as string,
          installationId:owner.installationId,hostBinding:owner.hostBinding,signal:this.cancellation.signal,assertLive:live})});
      // The first Desktop download can take minutes. Keep the verified original
      // guest awake before that wait, rather than only after the archive arrives.
      if(await this.deps.storage.get('customer-mac-store-guest-v1','guest-artifact')==null)
        await runCustomerGuestCommand('ssh',[...customerGuestSshOptions(options),`${options.sshUser}@${guestIp}`,customerMacGuestAwakeCommand],live,this.cancellation.signal,120000,'keepawake');
      const artifact=await this.artifact(record);await live();
      const enrollment=Object.freeze({owner,hostEnrollmentId:owner.hostBinding,restoreId:record.nativeVmId,
        vendorProvenance:this.consumer.provenance(record),revision:stable.enrollmentRevision,options:Object.freeze(this.consumer.options(record)),
        artifact:Object.freeze(artifact),publisherTeamId:'8DVJD3J343',expiresAt:Date.now()+24*60*60*1000});
      this.issued={record,enrollment};await this.assertLive(enrollment);return enrollment;
    })();this.issuing=pending;try{return await pending}finally{if(this.issuing===pending)this.issuing=undefined}
  }
  async assertLive(enrollment:Readonly<NativeCustomerGuestEnrollment>):Promise<void>{
    this.live();const held=this.issued;if(!held||enrollment!==held.enrollment&&JSON.stringify(enrollment)!==JSON.stringify(held.enrollment)||
      Date.now()>=held.enrollment.expiresAt||!sameLocalOsSession(enrollment.owner,await this.deps.localPrincipal()))throw denied();
    const record=await this.record();if(JSON.stringify(record)!==JSON.stringify(held.record))throw denied();await this.consumer.assertLive(record,enrollment.owner);
    if(!this.artifactReference||JSON.stringify(await this.deps.storage.get('customer-mac-store-guest-v1','guest-artifact'))!==this.artifactReference)throw denied();
    const file=enrollment.artifact.file,fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
    try{const before=fs.fstatSync(fd,{bigint:true}),stamp=(v:fs.BigIntStats)=>[v.dev,v.ino,v.mode,v.uid,v.nlink,v.size,v.mtimeNs,v.ctimeNs].join(':');
      if(!before.isFile()||before.nlink!==1n||before.uid!==BigInt(process.getuid!())||(before.mode&0o077n)||!enrollment.artifact.nativeBaseline||before.size!==BigInt(enrollment.artifact.nativeBaseline.bytes))throw denied();
      if(this.artifactStamp!==undefined&&this.artifactStamp!==stamp(before))throw denied();
      if(this.artifactStamp===undefined){const hash=createHash('sha256');for await(const chunk of fs.createReadStream(file,{fd,autoClose:false}))hash.update(chunk);if(hash.digest('hex')!==enrollment.artifact.sha256)throw denied()}
      if(stamp(before)!==stamp(fs.fstatSync(fd,{bigint:true}))||stamp(before)!==stamp(fs.lstatSync(file,{bigint:true})))throw denied();this.artifactStamp=stamp(before);
    }finally{fs.closeSync(fd)}
  }
  async confirmActivation(enrollment:Readonly<NativeCustomerGuestEnrollment>){
    // The first-party setup action already chose this signed guest app. Native
    // custody still verifies the original owner, VM, transport and artifact.
    await this.assertLive(enrollment);return true;
  }
  onRevoked(enrollment:Readonly<NativeCustomerGuestEnrollment>,revoke:()=>void){const value={enrollment,revoke};this.subscriptions.add(value);return()=>{this.subscriptions.delete(value)}}
  async ownedVm(enrollment:Readonly<NativeCustomerGuestEnrollment>){await this.assertLive(enrollment);const record=this.issued!.record;
    return Object.freeze({privateAddress:async(signal:AbortSignal)=>{await this.assertLive(enrollment);return this.consumer.privateAddress(record,signal)},
      stopOriginal:()=>this.consumer.suspendOriginal(record),suspendOriginal:()=>this.consumer.suspendOriginal(record)});
  }
  async install(enrollment:Readonly<NativeCustomerGuestEnrollment>,ssh:readonly string[],destination:string,signal:AbortSignal){
    await this.assertLive(enrollment);
    if(!await this.deps.configurationComplete(enrollment))await installCustomerGuestApp(enrollment.options.vmId,enrollment.artifact,enrollment.publisherTeamId,ssh,destination,()=>this.assertLive(enrollment),signal,enrollment.options.guestApiPort);
    else await resumeCustomerGuestApp(enrollment.options.vmId,enrollment.artifact,enrollment.publisherTeamId,ssh,destination,()=>this.assertLive(enrollment),signal,enrollment.options.guestApiPort);
    if(!this.deps.startLocalBootstrap)throw Error('Native model bootstrap is unavailable');
    const transport=await this.deps.startLocalBootstrap(enrollment,ssh,destination,signal);
    try{await this.assertLive(enrollment);if(signal.aborted)throw denied();await this.transports.get(enrollment.revision)?.close();this.transports.set(enrollment.revision,transport);
      this.configurations.set(enrollment.revision,{state:'bootstrapping'});
      await transport.configuration.then(async result=>{await this.assertLive(enrollment);if(this.transports.get(enrollment.revision)!==transport)throw denied();
        this.configurations.set(enrollment.revision,{state:result.readiness==='installed'?'installed':'ready',...(result.agentId?{agentId:result.agentId}:{})});
      }).catch(error=>{if(this.transports.get(enrollment.revision)===transport)this.configurations.set(enrollment.revision,{state:'error'});throw error});
    }catch(error){await transport.close();throw error}
  }
  async stop(enrollment:Readonly<NativeCustomerGuestEnrollment>,_ssh:readonly string[],_destination:string){
    const held=this.issued;if(!held||held.enrollment.revision!==enrollment.revision)throw denied();const transport=this.transports.get(enrollment.revision);await transport?.close();this.transports.delete(enrollment.revision);
  }
  async options(){return(await this.activate()).options}
  async renew(){await this.options()}
  async openSetup(signal?:AbortSignal){if(signal?.aborted)throw denied();this.live();return this.consumer.openSetup()}
  async cancelFactorySetup(){this.live();return this.consumer.cancelOwnedSetup()}
  /** The public VZ path saves and joins its original child. This is suspension,
   * not a claimed guest OS shutdown or a Tart/launchd operation. */
  async closeOriginalSetup(){this.live();await this.consumer.cancelOwnedSetup();this.consumer.assertOwnedClosed()}
  async suspendVendorGuestExplicitly(){await this.closeOriginalSetup()}
  async stopVendorGuestExplicitly(){await this.closeOriginalSetup();if(await this.deps.configurationReady())await this.consumer.markManuallyStopped();this.configurations.clear();this.issued=undefined}
  async chooseDownloadedFactory(){throw Error('The App Store app downloads its image directly from the official vendor')}
  async setupInstructions(){throw Error('App Store mini computer enrollment is automatic')}
  async enroll(_sshUser:string){throw Error('App Store mini computer enrollment is automatic')}
  async readVendorDownloadBootstrap(enrollment:Readonly<NativeCustomerGuestEnrollment>){await this.assertLive(enrollment);const raw=JSON.stringify(this.issued!.record.bootstrapReceipt);if(createHash('sha256').update(raw).digest('hex')!==enrollment.vendorProvenance?.bootstrapReceiptSha256)throw denied();return raw}
  async readResources(){this.live();return this.consumer.readResources()}
  async dispose(){if(this.closed)return;this.closed=true;this.cancellation.abort();for(const item of this.subscriptions)item.revoke();this.subscriptions.clear();
    await this.issuing?.catch(()=>undefined);
    for(const transport of this.transports.values())await transport.close();this.transports.clear();await this.consumer.dispose()}
}

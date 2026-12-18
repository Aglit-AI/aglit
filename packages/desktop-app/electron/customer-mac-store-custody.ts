import fs from 'node:fs';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import type {ComputerSetupResources} from '../../host-setup-shared/src/contracts/customer-computer-resources';
import type {NativeCustomerGuestCustody,NativeCustomerGuestEnrollment} from './customer-mac-guest-authority';
import type {CustomerMacGuestCustodyDependencies,CustomerMacGuestCustody} from '../controller-support/customer-mac-guest-custody';
import recordSchema from '../../host-setup-shared/src/contracts/customer-mac-store-guest.schema.json';
import {validateCustomerMacFactorySourceValue} from '../controller-support/customer-mac-factory-contract';
import {CustomerMacStoreConsumer,type MacStoreGuestRecord} from './customer-mac-store-consumer';
import {customerMacVendorImage} from '../controller-support/customer-mac-vendor-contract';
import {isAdmittedMacVmRuntime,type AdmittedMacStoreRuntime} from './customer-mac-store-runtime';
import {sameLocalOsIdentity,sameLocalOsSession,type CustomerLocalOsPrincipal} from './customer-local-os-owner';
import {approvedBaseline,parseCatalog} from '../../host-setup-shared/src/contracts/customer-mac-store-baseline-catalog.cjs';
import baselineCatalog from '../../host-setup-shared/src/contracts/customer-mac-store-baseline-catalog.json';
import {parseCustomerGuestBaseline,type NativeCustomerGuestBaseline as CustomerGuestBaseline} from '../../host-setup-shared/src/contracts/customer-guest-baseline-contract';
import {acquireCustomerGuestBaseline,recoverCustomerGuestBaseline,installedCustomerGuestBaseline} from '../controller-support/customer-guest-baseline';
import {installCustomerGuestApp,resumeCustomerGuestApp,repairUnconfiguredCustomerGuestApp,customerGuestExistingAppCommand,customerGuestSshOptions,runCustomerGuestCommand,type CustomerGuestArtifact} from '../controller-support/customer-mac-guest-provisioning';
import {bootstrapCustomerGuestNative} from '../controller-support/customer-guest-native-bootstrap';
import {customerMacGuestAwakeCommand} from '../controller-support/customer-mac-guest-awake';
import {CustomerMacStoreEnrollmentProbeError,readCustomerMacStoreEnrollment,stableCustomerMacStoreEnrollment} from './customer-mac-store-enrollment';
import {admittedCustomerGuestBaseline} from './customer-development-guest-baseline';
import {customerGuestArchiveIdentity} from '../controller-support/customer-guest-archive-identity';
import {getMacDevelopmentSourceCapability} from '../controller-support/customer-mac-development-capability';
import {installCustomerGuestLocalOwner} from '../controller-support/customer-guest-local-owner';
import {customerMacCliAccountCommand,customerMacCliBrowserSetupCommand,customerMacHostTransportCommand,type CustomerMacGuestAccountAction} from '../controller-support/customer-mac-cli-bootstrap';
import {createMiniComputerAccessGrant,MINI_COMPUTER_ACCESS_GRANT_NAMESPACE} from './mini-computer-host-access';
import {spawn} from 'node:child_process';
import {customerCliBootstrapResource} from './customer-cli-bootstrap';
import {parseCustomerCliBootstrap,type CustomerCliBootstrap} from '../../host-setup-shared/src/contracts/customer-cli-bootstrap.cjs';
import type {OriginalDesktopSourceGuest} from '../controller-support/customer-desktop-source-receiver';
import {VmUserFacingError} from './vm-error-chain';
import {startCustomerGuestMediaRelay} from '../controller-support/customer-guest-media-relay';
const denied=()=>Error('Original sandboxed mini computer custody required');
/** App Store custody owns an actual container VM and the original enrolled SSH
 * transport. It does not adapt Developer ID host/launchd or update capabilities. */
export class CustomerMacStoreCustody implements NativeCustomerGuestCustody {
  private closed=false;private readonly cancellation=new AbortController();
  private readonly consumer:CustomerMacStoreConsumer;
  private issued?:{record:Readonly<MacStoreGuestRecord>;enrollment:Readonly<NativeCustomerGuestEnrollment>};
  private readonly subscriptions=new Set<{enrollment:Readonly<NativeCustomerGuestEnrollment>;revoke:()=>void}>();
  private readonly transports=new Map<string,{close():Promise<void>}>();
  // Viewers cannot reach the NAT'd guest's TURN listener; forward to it from this host.
  private readonly mediaRelays=new Map<string,{close():Promise<void>}>();
  private readonly configurations=new Map<string,{state:'installed'|'bootstrapping'|'waiting-for-login'|'ready'|'error';employeeId?:string}>();
  private progress?:{vmId:string;phase:string;downloadedBytes?:number};private creating=false;
  private issuing?:Promise<Readonly<NativeCustomerGuestEnrollment>>;
  private developmentGuest?:OriginalDesktopSourceGuest;private selectingDevelopment?:Promise<OriginalDesktopSourceGuest>;
  private artifactStamp?:string;private artifactReference?:string;
  constructor(private readonly deps:CustomerMacGuestCustodyDependencies&{catalogId?:string;configurationReady():Promise<boolean>;configurationComplete(enrollment:Readonly<NativeCustomerGuestEnrollment>):Promise<boolean>;sourceDevelopment?:{start(enrollment:Readonly<NativeCustomerGuestEnrollment>,ssh:readonly string[],destination:string,signal:AbortSignal):Promise<void>}},private readonly admission:Readonly<AdmittedMacStoreRuntime>){
    if(!isAdmittedMacVmRuntime(admission))throw denied();
    this.consumer=new CustomerMacStoreConsumer({storage:deps.storage,admission,signal:this.cancellation.signal,
      catalogId:deps.catalogId,owner:deps.localPrincipal,assertRuntime:()=>this.live(),progress:value=>{this.progress=value;deps.onProgress?.(value)}});
  }
  private live(){this.deps.assertRuntime();if(this.closed||this.cancellation.signal.aborted||!isAdmittedMacVmRuntime(this.admission))throw denied()}
  inspectDesktop(){this.live();return this.consumer.inspectDesktop();}
  hasSavedRunningState(){this.live();return this.consumer.hasSavedRunningState();}
  private sourceDevelopment(){return this.deps.sourceDevelopment&&getMacDevelopmentSourceCapability()?this.deps.sourceDevelopment:undefined}
  private async record(){this.live();const record=await this.consumer.current();if(!record||record.state!=='enrolled')throw denied();return record}
  private async archiveRoot(slot?:'repair'){
    const root=path.join(this.deps.profile,slot==='repair'?'store-guest-repair':'store-guest-publisher');
    await fs.promises.mkdir(root,{recursive:true,mode:0o700});
    const st=await fs.promises.lstat(root);
    if(!st.isDirectory()||st.isSymbolicLink()||st.uid!==process.getuid?.()||(st.mode&0o077)||await fs.promises.realpath(root)!==root)throw denied();
    return root;
  }
  private async artifact(record:Readonly<MacStoreGuestRecord>):Promise<CustomerGuestArtifact>{
    const source=!!this.sourceDevelopment();
    const root=await this.archiveRoot();
    let previous=await this.deps.storage.get<unknown>('customer-mac-store-guest-v1','guest-artifact');
    if(previous!=null&&(previous as {kind?:unknown}).kind==='customer-mac-store-cli-artifact-v1'){
      validateCustomerMacFactorySourceValue(previous,recordSchema.$defs.artifact);
      const saved=previous as {owner:CustomerLocalOsPrincipal;basename:string;descriptorSha256:string;cliBootstrap:CustomerCliBootstrap};
      if(source||!sameLocalOsIdentity(saved.owner,record.owner))throw denied();
      const descriptor=parseCustomerCliBootstrap(saved.cliBootstrap);
      if(createHash('sha256').update(JSON.stringify(descriptor)).digest('hex')!==saved.descriptorSha256)throw denied();
      const artifact=Object.freeze({file:path.join(root,saved.basename),sha256:descriptor.archiveSha256,cliBootstrap:descriptor});
      await this.consumer.assertLive(record);await this.assertArtifactFile(artifact);await this.consumer.assertLive(record);
      this.artifactReference=JSON.stringify(previous);return artifact;
    }
    if(previous==null&&!source){
      // New Store setup receives only the small native Host bootstrap capsule.
      // Existing baseline records below retain their original app/profile.
      await this.consumer.assertLive(record);
      const file=path.join(root,'customer-cli-bootstrap.zip');
      const resource=await customerCliBootstrapResource(this.admission.mode==='desktop'?this.admission:undefined,file);
      if(resource.file!==file){
        try{await fs.promises.copyFile(resource.file,file,fs.constants.COPYFILE_EXCL);await fs.promises.chmod(file,0o600)}
        catch(error){if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error}
      }
      const artifact=Object.freeze({...resource,file});await this.assertArtifactFile(artifact);await this.consumer.assertLive(record);
      const reference={kind:'customer-mac-store-cli-artifact-v1',owner:record.owner,basename:path.basename(file),
        descriptorSha256:createHash('sha256').update(JSON.stringify(resource.cliBootstrap)).digest('hex'),cliBootstrap:resource.cliBootstrap};
      validateCustomerMacFactorySourceValue(reference,recordSchema.$defs.artifact);
      if(await this.deps.storage.get('customer-mac-store-guest-v1','guest-artifact')!=null)throw denied();
      await this.deps.storage.put('customer-mac-store-guest-v1','guest-artifact',reference);this.artifactReference=JSON.stringify(reference);return artifact;
    }
    const baseline=installedCustomerGuestBaseline(),baselineSha256=createHash('sha256').update(JSON.stringify(baseline,Object.keys(baseline).sort())).digest('hex');
    if(!source&&baseline.kind==='aglit-local-development-guest-baseline-v1'&&previous!=null){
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
      const saved=previous as {owner:CustomerLocalOsPrincipal;basename:string;baselineSha256:string;nativeBaseline?:CustomerGuestBaseline;archiveSlot?:'repair'};
      if(!sameLocalOsIdentity(saved.owner,record.owner))throw denied();
      const original=source&&saved.nativeBaseline?.kind==='aglit-customer-native-guest-archive-v2'?approvedBaseline(saved.nativeBaseline,saved.nativeBaseline,parseCustomerGuestBaseline):baseline.kind==='aglit-local-development-guest-baseline-v1'?admittedCustomerGuestBaseline(saved.nativeBaseline):approvedBaseline(saved.nativeBaseline??baseline,baseline,parseCustomerGuestBaseline);
      if(!source&&baseline.kind==='aglit-local-development-guest-baseline-v1'&&original.kind!=='aglit-local-development-guest-baseline-v1')throw denied();
      if(!['aglit-customer-native-guest-archive-v2','aglit-local-development-guest-baseline-v1'].includes(original.kind)||createHash('sha256').update(JSON.stringify(original,Object.keys(original).sort())).digest('hex')!==saved.baselineSha256)
        throw Error('Original guest publisher metadata is unavailable; existing files are preserved');
      this.artifactReference=JSON.stringify(previous);
      return Object.freeze({file:path.join(saved.archiveSlot?await this.archiveRoot(saved.archiveSlot):root,saved.basename),sha256:original.sha256,nativeBaseline:original});
    }
    if(baseline.kind==='aglit-local-development-guest-baseline-v1')admittedCustomerGuestBaseline(baseline);else approvedBaseline(baseline,baseline,parseCustomerGuestBaseline);
    const allowed=!source&&baseline.kind==='aglit-local-development-guest-baseline-v1'?[baseline]:parseCatalog(baselineCatalog,parseCustomerGuestBaseline).baselines;
    const recovered=await recoverCustomerGuestBaseline(root,allowed,()=>this.consumer.assertLive(record),this.cancellation.signal);
    const reuse=recovered&&(source||JSON.stringify(recovered.nativeBaseline)===JSON.stringify(baseline));
    const archiveSlot=recovered&&!reuse?'repair':undefined;
    const destination=archiveSlot?await this.archiveRoot(archiveSlot):root;
    const artifact=reuse?recovered:(archiveSlot?await recoverCustomerGuestBaseline(destination,[baseline],()=>this.consumer.assertLive(record),this.cancellation.signal):null)??
      await acquireCustomerGuestBaseline(destination,()=>this.consumer.assertLive(record),this.cancellation.signal);
    const admitted=artifact.nativeBaseline;
    if(!admitted||!['aglit-customer-native-guest-archive-v2','aglit-local-development-guest-baseline-v1'].includes(admitted.kind)||artifact.sha256!==admitted.sha256||
      (!source&&JSON.stringify(admitted)!==JSON.stringify(baseline)))throw denied();
    const reference={kind:'customer-mac-store-guest-artifact-v1',owner:record.owner,basename:path.basename(artifact.file),
      ...(archiveSlot?{archiveSlot}:{}),baselineSha256:createHash('sha256').update(JSON.stringify(admitted,Object.keys(admitted).sort())).digest('hex'),nativeBaseline:admitted};
    validateCustomerMacFactorySourceValue(reference,recordSchema.$defs.artifact);await this.consumer.assertLive(record);
    if(JSON.stringify(installedCustomerGuestBaseline())!==JSON.stringify(baseline)||await this.deps.storage.get('customer-mac-store-guest-v1','guest-artifact')!=null)throw denied();
    await this.deps.storage.put('customer-mac-store-guest-v1','guest-artifact',reference);this.artifactReference=JSON.stringify(reference);return artifact;
  }
  /** Historical baselines remain valid for configured guests. First setup must
   * use the current admitted app, including when an older download was recovered.
   * The original enrollment is not published until repair has committed. */
  private async repairInitialApp(enrollment:Readonly<NativeCustomerGuestEnrollment>):Promise<Readonly<NativeCustomerGuestEnrollment>>{
    if(enrollment.artifact.cliBootstrap)return enrollment;
    const baseline=installedCustomerGuestBaseline(),original=enrollment.artifact.nativeBaseline;
    if(baseline.kind!=='aglit-customer-native-guest-archive-v2'||original?.kind!=='aglit-customer-native-guest-archive-v2'||
      JSON.stringify(baseline)===JSON.stringify(original)||await this.deps.configurationComplete(enrollment))return enrollment;
    approvedBaseline(baseline,baseline,parseCustomerGuestBaseline);approvedBaseline(original,baseline,parseCustomerGuestBaseline);
    const previous=this.artifactReference!,namespace='customer-mac-store-guest-v1',key='initial-app-repair';
    const digest=(value:string)=>createHash('sha256').update(value).digest('hex');
    const baselineSha256=digest(JSON.stringify(baseline,Object.keys(baseline).sort()));
    const live=async()=>{
      await this.assertLive(enrollment);
      if(await this.deps.configurationComplete(enrollment)||JSON.stringify(installedCustomerGuestBaseline())!==JSON.stringify(baseline))throw denied();
    };
    await live();const root=await this.archiveRoot('repair');
    let intent=await this.deps.storage.get<any>(namespace,key),nextArtifact:CustomerGuestArtifact;
    const binding={installationId:enrollment.owner.installationId,hostBinding:enrollment.owner.hostBinding,vmId:enrollment.options.vmId,
      enrollmentRevision:enrollment.revision,previousReferenceSha256:digest(previous),nextBaselineSha256:baselineSha256};
    if(intent!=null){
      validateCustomerMacFactorySourceValue(intent,recordSchema.$defs.initialAppRepair);
      if(intent.state!=='prepared'||Object.entries(binding).some(([k,value])=>intent[k]!==value))throw denied();
      nextArtifact=Object.freeze({file:path.join(root,intent.nextBasename),sha256:baseline.sha256,nativeBaseline:baseline});
    }else{
      this.progress={vmId:enrollment.options.vmId,phase:'Updating your mini computer apps…'};
      nextArtifact=await recoverCustomerGuestBaseline(root,[baseline],live,this.cancellation.signal)??
        await acquireCustomerGuestBaseline(root,live,this.cancellation.signal);
      if(JSON.stringify(nextArtifact.nativeBaseline)!==JSON.stringify(baseline)||nextArtifact.sha256!==baseline.sha256)throw denied();
      intent={kind:'customer-mac-store-initial-app-repair-v1',state:'prepared',...binding,nextBasename:path.basename(nextArtifact.file)};
      validateCustomerMacFactorySourceValue(intent,recordSchema.$defs.initialAppRepair);await live();
      if(await this.deps.storage.get(namespace,key)!=null)throw denied();
      await this.deps.storage.put(namespace,key,intent);
    }
    const expected=JSON.stringify(intent),assertPrepared=async()=>{
      await live();await this.archiveRoot('repair');
      if(JSON.stringify(await this.deps.storage.get(namespace,key))!==expected)throw denied();
    };
    await assertPrepared();
    const guestIp=await this.consumer.privateAddress(this.issued!.record,this.cancellation.signal);
    await repairUnconfiguredCustomerGuestApp({enrollment,nextArtifact,sshArgs:customerGuestSshOptions(enrollment.options),
      destination:enrollment.options.sshUser+'@'+guestIp,assertLive:assertPrepared,signal:this.cancellation.signal});
    await assertPrepared();
    const reference={kind:'customer-mac-store-guest-artifact-v1',owner:enrollment.owner,archiveSlot:'repair',
      basename:intent.nextBasename,baselineSha256,nativeBaseline:baseline};
    validateCustomerMacFactorySourceValue(reference,recordSchema.$defs.artifact);
    await this.deps.storage.put(namespace,'guest-artifact',reference);
    this.artifactReference=JSON.stringify(reference);this.artifactStamp=undefined;
    const next=Object.freeze({...enrollment,artifact:Object.freeze(nextArtifact)});
    this.issued={record:this.issued!.record,enrollment:next};await this.assertLive(next);
    await this.deps.storage.put(namespace,key,{...intent,state:'committed'});
    return next;
  }
  async create(resources?:ComputerSetupResources){this.live();if(this.creating)throw denied();this.creating=true;this.progress=undefined;
    try{return await this.consumer.create(resources)}finally{this.creating=false}}
  async current():ReturnType<CustomerMacGuestCustody['current']>{
    this.live();const record=await this.consumer.current();if(!record)return{state:'new',setupMethod:'vendor',imageDigest:customerMacVendorImage.digest};
    return{state:this.creating?'creating':record.state==='enrolled'?'enrolled':'setup',vmId:record.vmId,setupMethod:'vendor',imageDigest:record.imageDigest,
      ...((this.creating||this.issuing)&&this.progress?this.progress:{}),...(!this.creating&&record.state==='interrupted'?{phase:'Setup was interrupted. Your mini computer is preserved.'}:{}),
      manuallyStopped:record.manuallyStopped,renewalRequired:!this.issued||Date.now()>=this.issued.enrollment.expiresAt,
      ...(this.issued?{configuration:this.configurations.get(this.issued.enrollment.revision)}:{})};
  }
  async resolve(vmId:string):Promise<Readonly<NativeCustomerGuestEnrollment>>{
    if(!this.issued||this.issued.record.vmId!==vmId)throw denied();await this.assertLive(this.issued.enrollment);return this.issued.enrollment;
  }
  private async activate(renewDesktop=false):Promise<Readonly<NativeCustomerGuestEnrollment>>{
    const atStage=async <Value>(stage:string,operation:()=>Value|Promise<Value>):Promise<Value>=>{
      try{return await operation()}catch(error){
        if(this.admission.mode==='desktop'){
          const detail=error instanceof CustomerMacStoreEnrollmentProbeError?` (${error.stage})`:'';
          console.error(`[Desktop macOS VM] Guest activation failed: ${stage}${detail}`);
        }
        throw error;
      }
    };
    let record=await atStage('read saved enrollment',()=>this.record());
    if(renewDesktop){
      if(this.admission.mode!=='desktop'||await this.consumer.inspectDesktop()!=='running')throw denied();
    }else{
      await atStage('start native guest',()=>this.consumer.start(record));
      record=await atStage('reload saved enrollment',()=>this.record());
    }
    if(this.issuing)return this.issuing;
    if(this.issued&&Date.now()<this.issued.enrollment.expiresAt){const enrollment=this.issued.enrollment;await atStage('validate existing enrollment',()=>this.assertLive(enrollment));return enrollment}
    const pending=(async()=>{const owner=await atStage('resolve local owner',()=>this.deps.localPrincipal());await atStage('validate owner and enrollment',()=>this.consumer.assertLive(record,owner));
      // A running guest may outlive its 24-hour capability. A CLI read must
      // never start a VM, create an enrollment or provision a replacement.
      const original=renewDesktop?this.issued:undefined;
      if(renewDesktop&&(!original||!sameLocalOsSession(original.enrollment.owner,owner)||
        JSON.stringify(original.record)!==JSON.stringify(record)))throw denied();
      // Expiry revokes the old capability, not the saved VM or its enrollment.
      // Join its original transport before issuing a fresh native capability.
      if(this.issued){
        const previous=this.issued;
        if(Date.now()<previous.enrollment.expiresAt)throw denied();
        for(const item of this.subscriptions){if(JSON.stringify(item.enrollment)===JSON.stringify(previous.enrollment)){item.revoke();this.subscriptions.delete(item)}}
        await this.transports.get(previous.enrollment.revision)?.close();
        this.live();if(this.issued!==previous)throw denied();await this.consumer.assertLive(record,owner);
        this.transports.delete(previous.enrollment.revision);
        // Retain the expired binding for a later retry if the probe fails.
        if(!original){this.issued=undefined;this.artifactStamp=undefined;this.developmentGuest=undefined;}
      }
      const live=async()=>{this.live();await this.consumer.assertLive(record,owner);};
      const options=await atStage('read guest connection options',()=>this.consumer.options(record));
      const guestIp=await atStage('resolve private guest address',()=>this.consumer.privateAddress(record,this.cancellation.signal));
      const stable=await atStage('verify guest enrollment over SSH',()=>stableCustomerMacStoreEnrollment({record,storage:this.deps.storage,assertLive:live,
        expectedRevision:original?.enrollment.revision,
        observe:async()=>readCustomerMacStoreEnrollment({options,
          guestIp,guestUuid:record.bootstrapReceipt!.actualGuestUuid as string,
          installationId:owner.installationId,hostBinding:owner.hostBinding,signal:this.cancellation.signal,assertLive:live})}));
      if(original){
        await this.assertBinding(original.enrollment,record);
        if(this.issued!==original)throw denied();
        const enrollment=Object.freeze({...original.enrollment,expiresAt:Date.now()+24*60*60*1000});
        this.issued={record,enrollment};
        return enrollment;
      }
      // The first Desktop download can take minutes. Keep the verified original
      // guest awake before that wait, rather than only after the archive arrives.
      if(await this.deps.storage.get('customer-mac-store-guest-v1','guest-artifact')==null)
        await atStage('keep guest awake',()=>runCustomerGuestCommand('ssh',[...customerGuestSshOptions(options),`${options.sshUser}@${guestIp}`,customerMacGuestAwakeCommand],live,this.cancellation.signal,120000,'keepawake'));
      const artifact=await atStage('prepare guest runtime artifact',()=>this.artifact(record));await atStage('revalidate owner and enrollment',live);
      const enrollment=Object.freeze({owner,hostEnrollmentId:owner.hostBinding,restoreId:record.nativeVmId,
        vendorProvenance:this.consumer.provenance(record),revision:stable.enrollmentRevision,options:Object.freeze(this.consumer.options(record)),
        artifact:Object.freeze(artifact),publisherTeamId:'8DVJD3J343',expiresAt:Date.now()+24*60*60*1000});
      this.issued={record,enrollment};await atStage('validate issued enrollment',()=>this.assertLive(enrollment));
      try{return this.sourceDevelopment()?enrollment:await atStage('repair initial guest app',()=>this.repairInitialApp(enrollment))}catch(error){this.issued=undefined;this.artifactStamp=undefined;throw error}
    })();this.issuing=pending;try{return await pending}finally{if(this.issuing===pending)this.issuing=undefined}
  }
  async assertLive(enrollment:Readonly<NativeCustomerGuestEnrollment>):Promise<void>{
    this.live();const held=this.issued;if(!held||enrollment!==held.enrollment&&JSON.stringify(enrollment)!==JSON.stringify(held.enrollment)||
      Date.now()>=held.enrollment.expiresAt)throw denied();
    await this.assertBinding(enrollment,held.record);
    if(this.issued!==held||Date.now()>=held.enrollment.expiresAt)throw denied();
  }
  private async assertBinding(enrollment:Readonly<NativeCustomerGuestEnrollment>,expected:Readonly<MacStoreGuestRecord>){
    if(!sameLocalOsSession(enrollment.owner,await this.deps.localPrincipal()))throw denied();
    const record=await this.record();if(JSON.stringify(record)!==JSON.stringify(expected))throw denied();await this.consumer.assertLive(record,enrollment.owner);
    if(!this.artifactReference||JSON.stringify(await this.deps.storage.get('customer-mac-store-guest-v1','guest-artifact'))!==this.artifactReference)throw denied();
    await this.assertArtifactFile(enrollment.artifact);
  }
  private async assertArtifactFile(artifact:Readonly<CustomerGuestArtifact>):Promise<void>{
    let bytes:number;
    if(artifact.cliBootstrap){
      const descriptor=parseCustomerCliBootstrap(artifact.cliBootstrap);
      if(artifact.nativeBaseline||artifact.sha256!==descriptor.archiveSha256)throw denied();bytes=descriptor.archiveBytes;
    }else{
      if(!artifact.nativeBaseline||artifact.sha256!==artifact.nativeBaseline.sha256)throw denied();bytes=artifact.nativeBaseline.bytes;
    }
    const file=artifact.file;if(await fs.promises.realpath(file)!==file)throw denied();
    const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
    try{const before=fs.fstatSync(fd,{bigint:true}),stamp=(v:fs.BigIntStats)=>[v.dev,v.ino,v.mode,v.uid,v.nlink,v.size,v.mtimeNs,v.ctimeNs].join(':');
      if(!before.isFile()||before.nlink!==1n||before.uid!==BigInt(process.getuid!())||(before.mode&0o077n)||before.size!==BigInt(bytes))throw denied();
      if(this.artifactStamp!==undefined&&this.artifactStamp!==stamp(before))throw denied();
      if(this.artifactStamp===undefined){const hash=createHash('sha256');for await(const chunk of fs.createReadStream(file,{fd,autoClose:false}))hash.update(chunk);if(hash.digest('hex')!==artifact.sha256)throw denied()}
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
  async originalDevelopmentGuest():Promise<OriginalDesktopSourceGuest|undefined>{
    if(!this.sourceDevelopment()||!this.developmentGuest)return;await this.developmentGuest.assertLive();return this.developmentGuest;
  }
  private async selectDevelopmentGuest(enrollment:Readonly<NativeCustomerGuestEnrollment>,ssh:readonly string[],destination:string):Promise<OriginalDesktopSourceGuest>{
    if(!this.selectingDevelopment){const pending=this.selectDevelopmentGuestOnce(enrollment,ssh,destination);this.selectingDevelopment=pending;void pending.finally(()=>{if(this.selectingDevelopment===pending)this.selectingDevelopment=undefined}).catch(()=>undefined)}
    const selected=await this.selectingDevelopment;if(selected.enrollment!==enrollment||selected.destination!==destination||JSON.stringify(selected.sshArgs)!==JSON.stringify(ssh))throw denied();return selected;
  }
  private async selectDevelopmentGuestOnce(enrollment:Readonly<NativeCustomerGuestEnrollment>,ssh:readonly string[],destination:string):Promise<OriginalDesktopSourceGuest>{
    await this.assertLive(enrollment);if(!this.sourceDevelopment())throw denied();
    const record=this.issued!.record,options=this.consumer.options(record),actual=options.sshUser+'@'+await this.consumer.privateAddress(record,this.cancellation.signal);
    // The authority admits installation through its original bootstrap
    // transport, including the cold-boot handshake policy.
    if(destination!==actual||JSON.stringify(ssh)!==JSON.stringify(customerGuestSshOptions(options,'bootstrap')))throw denied();
    const namespace='customer-mac-store-guest-v1',key='desktop-development-session:'+record.vmId;
    const binding={installationId:enrollment.owner.installationId,hostBinding:enrollment.owner.hostBinding,vmId:record.vmId,enrollmentRevision:enrollment.revision};
    let saved=await this.deps.storage.get<any>(namespace,key);
    if(saved==null){saved={kind:'aglit-mac-store-desktop-development-session-v1',...binding,sourceSessionId:randomUUID()};validateCustomerMacFactorySourceValue(saved,recordSchema.$defs.desktopDevelopmentSession);await this.assertLive(enrollment);if(await this.deps.storage.get(namespace,key)!=null)throw denied();await this.deps.storage.put(namespace,key,saved)}
    validateCustomerMacFactorySourceValue(saved,recordSchema.$defs.desktopDevelopmentSession);if(Object.entries(binding).some(([name,value])=>saved[name]!==value))throw denied();
    await this.assertLive(enrollment);if(!this.sourceDevelopment())throw denied();
    const exact=JSON.stringify(saved),assertLive=async()=>{await this.assertLive(enrollment);if(!this.sourceDevelopment()||JSON.stringify(await this.deps.storage.get(namespace,key))!==exact)throw denied()};await assertLive();
    return Object.freeze({enrollment,sourceSessionId:saved.sourceSessionId,sshArgs:Object.freeze([...ssh]),destination,assertLive,
      coldClose:async(shutdown:(issued:()=>void)=>Promise<void>)=>{this.live();if(!this.sourceDevelopment()||JSON.stringify(await this.deps.storage.get(namespace,key))!==exact)throw denied();await this.consumer.coldCloseOriginal(record,shutdown)}});
  }
  async install(enrollment:Readonly<NativeCustomerGuestEnrollment>,ssh:readonly string[],destination:string,signal:AbortSignal){
    await this.assertLive(enrollment);
    const source=this.sourceDevelopment();
    if(source){
      const original=await this.selectDevelopmentGuest(enrollment,ssh,destination);
      // An existing native base is attested without resuming its packaged job.
      // Only canonical app absence permits the normal one-time installation.
      const identity=await customerGuestArchiveIdentity(enrollment.artifact.file,enrollment.artifact.sha256);
      try{await runCustomerGuestCommand('ssh',[...ssh,destination,customerGuestExistingAppCommand(enrollment.options.vmId,enrollment.publisherTeamId,identity,enrollment.options.guestApiPort,enrollment.artifact.nativeBaseline,false)],()=>this.assertLive(enrollment),signal,120000,'install')}
      catch(error){if(!(error instanceof Error)||Object.getOwnPropertyDescriptor(error,'guestCommandFailure')?.value?.status!==75)throw error;
        await installCustomerGuestApp(enrollment.options.vmId,enrollment.artifact,enrollment.publisherTeamId,ssh,destination,()=>this.assertLive(enrollment),signal,enrollment.options.guestApiPort)}
      await installCustomerGuestLocalOwner({enrollment,sshArgs:ssh,destination,signal,assertLive:original.assertLive});
      this.developmentGuest=original;console.info(JSON.stringify({kind:'aglit-host-development-setup-phase-v1',phase:'waiting-for-desktop-source'}));await source.start(enrollment,ssh,destination,signal);console.info(JSON.stringify({kind:'aglit-host-development-setup-phase-v1',phase:'desktop-source-ready'}));await this.assertLive(enrollment);if(!this.sourceDevelopment())throw denied();}
    else{
      if(enrollment.artifact.cliBootstrap){
        await runCustomerGuestCommand('ssh',[...ssh,destination,customerMacHostTransportCommand()],()=>this.assertLive(enrollment),signal,420000,'prepare-install');
        await installCustomerGuestLocalOwner({enrollment,sshArgs:ssh,destination,signal,assertLive:()=>this.assertLive(enrollment)});
      }
      if(!await this.deps.configurationComplete(enrollment))await installCustomerGuestApp(enrollment.options.vmId,enrollment.artifact,enrollment.publisherTeamId,ssh,destination,()=>this.assertLive(enrollment),signal,enrollment.options.guestApiPort);
      else await resumeCustomerGuestApp(enrollment.options.vmId,enrollment.artifact,enrollment.publisherTeamId,ssh,destination,()=>this.assertLive(enrollment),signal,enrollment.options.guestApiPort);
    }
    await this.startMediaRelay(enrollment,ssh,destination,signal);
    // Direct Desktop VMs finish their account and provider setup in the guest.
    if(this.admission.mode==='desktop')return;
    if(!this.deps.startLocalBootstrap)throw Error('Native model bootstrap is unavailable');
    if(source)console.info(JSON.stringify({kind:'aglit-host-development-setup-phase-v1',phase:'guest-configuration'}));
    const transport=await this.deps.startLocalBootstrap(enrollment,ssh,destination,signal);
    try{await this.assertLive(enrollment);if(signal.aborted)throw denied();await this.transports.get(enrollment.revision)?.close();this.transports.set(enrollment.revision,transport);
      this.configurations.set(enrollment.revision,{state:'bootstrapping'});
      await transport.configuration.then(async result=>{await this.assertLive(enrollment);if(this.transports.get(enrollment.revision)!==transport)throw denied();
        this.configurations.set(enrollment.revision,{state:result.readiness==='installed'?'installed':'ready',...(result.employeeId?{employeeId:result.employeeId}:{})});
      }).catch(error=>{if(this.transports.get(enrollment.revision)===transport)this.configurations.set(enrollment.revision,{state:'error'});throw error});
    }catch(error){await transport.close();throw error}
  }
  private async startMediaRelay(enrollment:Readonly<NativeCustomerGuestEnrollment>,ssh:readonly string[],destination:string,signal:AbortSignal){
    await this.mediaRelays.get(enrollment.revision)?.close();this.mediaRelays.delete(enrollment.revision);
    try{this.mediaRelays.set(enrollment.revision,startCustomerGuestMediaRelay({guestIp:destination.slice(destination.indexOf('@')+1),ssh,destination,assertLive:()=>this.assertLive(enrollment),signal}))}
    catch{/* Streams keep their other ICE routes. */}
  }
  async stop(enrollment:Readonly<NativeCustomerGuestEnrollment>,_ssh:readonly string[],_destination:string){
    const held=this.issued;if(!held||JSON.stringify(held.enrollment)!==JSON.stringify(enrollment))throw denied();await this.mediaRelays.get(enrollment.revision)?.close();this.mediaRelays.delete(enrollment.revision);const transport=this.transports.get(enrollment.revision);await transport?.close();this.transports.delete(enrollment.revision);if(this.developmentGuest?.enrollment.revision===enrollment.revision)this.developmentGuest=undefined;
  }
  private async desktopConnection(){
    if (this.admission.mode !== 'desktop' || !this.issued) throw denied();
    if(Date.now()>=this.issued.enrollment.expiresAt)await this.activate(true);
    const held=this.issued;
    if(!held)throw denied();
    await this.assertLive(held.enrollment);
    return held;
  }
  async desktopSsh() {
    const { record, enrollment } = await this.desktopConnection();
    const address = await this.consumer.privateAddress(record, AbortSignal.timeout(15000));
    await this.assertLive(enrollment);
    const options = enrollment.options;
    return {
      executable: '/usr/bin/ssh',
      args: [...customerGuestSshOptions(options).filter(argument => argument !== '-T'), `${options.sshUser}@${address}`],
    };
  }

  async openDesktopView() {
    if (this.admission.mode !== 'desktop') throw denied();
    this.live();
    await this.consumer.openDesktopView();
  }

  async initializeDesktopGuest() {
    const { enrollment, record } = await this.desktopConnection();
    if (!enrollment.artifact.cliBootstrap) throw denied();
    const assertLive = () => this.assertLive(enrollment);
    const signal = AbortSignal.any([this.cancellation.signal, AbortSignal.timeout(45 * 60000)]);
    const address = () => this.consumer.privateAddress(record, signal);
    const privateIp = await address();
    await bootstrapCustomerGuestNative({ enrollment, privateIp, assertLive, assertConsent: assertLive, signal });
    // The native prerequisite script may reboot the guest to settle login or audio.
    const { options, artifact, publisherTeamId } = enrollment;
    const ssh = customerGuestSshOptions(options, 'bootstrap');
    const destination = `${options.sshUser}@${await address()}`;
    await resumeCustomerGuestApp(options.vmId, artifact, publisherTeamId, ssh, destination, assertLive, signal, options.guestApiPort);
    try {
      await runCustomerGuestCommand('/usr/bin/ssh', [...ssh,destination,customerMacCliBrowserSetupCommand()], assertLive, signal, 180000);
    } catch (error) {
      signal.throwIfAborted();
      await assertLive();
      throw Object.assign(new VmUserFacingError('The managed Chrome extension did not connect in this VM. Check the guest runtime and Chrome, then retry setup.'), {cause:error});
    }
  }

  /** Account and access actions for the original guest runtime, over the
   * enrolled SSH transport. Enabling Anywhere Access is decided here, by the
   * host's custody: the grant is signed with the host identity this guest
   * enrolled, so the guest runtime needs no local approval click. */
  async desktopGuestAccount(action:CustomerMacGuestAccountAction|'enable-access',fields:Record<string,string>={}):Promise<Record<string,unknown>>{
    const { enrollment, record } = await this.desktopConnection();
    if (!enrollment.artifact.cliBootstrap) throw denied();
    const assertLive = () => this.assertLive(enrollment);
    const signal = AbortSignal.any([this.cancellation.signal, AbortSignal.timeout(5 * 60000)]);
    const { options } = enrollment;
    const destination = `${options.sshUser}@${await this.consumer.privateAddress(record, signal)}`;
    const run = async (guestAction:CustomerMacGuestAccountAction, guestFields:Record<string,string>) => {
      await assertLive();
      const output = await runBounded('/usr/bin/ssh', [...customerGuestSshOptions(options), destination, customerMacCliAccountCommand()],
        JSON.stringify({ action: guestAction, fields: guestFields }), signal, 150000);
      await assertLive();
      return JSON.parse(output) as Record<string, unknown>;
    };
    if (action !== 'enable-access') return run(action, fields);
    const status = await run('status', {});
    if (typeof status.email !== 'string' || !status.email) throw new VmUserFacingError('Sign in to Aglit in this VM before enabling Anywhere Access. Pass --account EMAIL to aglit vm init.');
    if (status.enabled === true) return status;
    if (status.hostAccessGrantVersion !== 1) throw new VmUserFacingError('Update the Aglit runtime in this VM before the host can enable Anywhere Access. Rerun aglit vm init after it updates.');
    if (typeof status.miniComputerOwnerSha256 !== 'string') throw denied();
    const grant = createMiniComputerAccessGrant({ vmId: options.vmId, installationId: enrollment.owner.installationId,
      ownerSha256: status.miniComputerOwnerSha256, email: status.email,
      deviceId: typeof status.deviceId === 'string' && status.deviceId ? status.deviceId : null });
    await assertLive();
    const signature = await runBounded('/usr/bin/ssh-keygen', ['-Y', 'sign', '-f', options.sshIdentityFile, '-n', MINI_COMPUTER_ACCESS_GRANT_NAMESPACE],
      grant, signal, 15000);
    return run('host-access-grant', { grant: grant.toString('base64'), signature: Buffer.from(signature).toString('base64') });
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
  get diskOperationPending(){return this.consumer.diskOperationPending}
  async diskState(){this.live();return this.consumer.diskState()}
  async ensureDesktopDisk(diskGB:number,prepareRestart?:()=>Promise<void>){this.live();await this.consumer.ensureDesktopDisk(diskGB,prepareRestart)}
  async physicalCapacity(){this.live();const enrollment=await this.current();if(enrollment.state!=='enrolled'||!enrollment.vmId)throw denied();
    const original=await this.resolve(enrollment.vmId);await this.assertLive(original);const value=await this.consumer.physicalCapacity();await this.assertLive(original);return value}
  async queueDiskGrowth(diskGB:number,operationId:string){this.live();return this.consumer.queueDiskGrowth(diskGB,operationId)}
  async deleteComputer(){
    this.live();
    if(this.creating||this.issuing||this.diskOperationPending)throw Error('Finish the current computer action first');
    await this.cancelFactorySetup();
    for(const item of this.subscriptions)item.revoke();this.subscriptions.clear();
    for(const transport of this.transports.values())await transport.close();this.transports.clear();
    for(const relay of this.mediaRelays.values())await relay.close();this.mediaRelays.clear();
    await this.consumer.deleteComputer();
    this.issued=undefined;this.developmentGuest=undefined;this.configurations.clear();this.artifactStamp=undefined;this.artifactReference=undefined;
    await this.deps.storage.put('customer-mac-store-guest-v1','guest-artifact',null);
  }
  async dispose(){if(this.closed)return;this.closed=true;this.developmentGuest=undefined;this.cancellation.abort();for(const item of this.subscriptions)item.revoke();this.subscriptions.clear();
    await this.issuing?.catch(()=>undefined);
    for(const transport of this.transports.values())await transport.close();this.transports.clear();
    for(const relay of this.mediaRelays.values())await relay.close();this.mediaRelays.clear();await this.consumer.dispose()}
}

/** Runs one fixed host-side program with stdin, bounded stdout and a short guest error. */
function runBounded(executable:string,args:readonly string[],input:string|Buffer,signal:AbortSignal,timeoutMs:number):Promise<string>{
  return new Promise((resolve,reject)=>{
    const child=spawn(executable,[...args],{stdio:['pipe','pipe','pipe'],signal});
    let stdout='',stderr='';
    child.stdout!.setEncoding('utf8').on('data',chunk=>{stdout+=chunk;if(stdout.length>65536)child.kill('SIGKILL')});
    child.stderr!.setEncoding('utf8').on('data',chunk=>{stderr=(stderr+chunk).slice(-512)});
    const timer=setTimeout(()=>child.kill('SIGKILL'),timeoutMs);
    child.once('error',error=>{clearTimeout(timer);reject(error)});
    child.once('close',code=>{
      clearTimeout(timer);
      if(code===0&&stdout.length<=65536)return resolve(stdout);
      // Guest account errors (a wrong sign-in code, a changed account) are shown as text only.
      const detail=stderr.replace(/[^\x20-\x7e]/g,' ').trim();
      reject(new VmUserFacingError(detail&&path.basename(executable)==='ssh'?`The VM answered: ${detail}`:'The VM account step did not complete. Retry aglit vm init.'));
    });
    child.stdin!.end(input);
  });
}

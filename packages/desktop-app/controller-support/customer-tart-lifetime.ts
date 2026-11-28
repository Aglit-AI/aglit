import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import os from 'node:os';
import type { Readable } from 'node:stream';
import schema from '../../host-app/electron/customer-tart-lifetime.schema.json';
import diagnosticSchema from './customer-tart-lifetime-diagnostic.schema.json';
import { parseFactoryJson, validateCustomerMacFactorySourceValue } from './customer-mac-factory-contract';

export type LifetimeDiagnostic={kind:'aglit-customer-tart-lifetime-diagnostic-v1';phase:typeof diagnosticSchema.properties.phase.enum[number];errorClass:'guard'};
const unavailable = (diagnostic?:LifetimeDiagnostic) => {
  const error=new Error('Original mini computer lifetime owner unavailable; its setup is preserved');
  if(diagnostic)Object.defineProperty(error,'nativeLifetimeDiagnostic',{value:diagnostic,enumerable:false});
  return error;
};
const admitted = new WeakSet<CustomerTartLifetime>();
// Exact authored schema bytes in this source closure; refresh only with reviewed schema changes.
export const customerTartLifetimeSchemaSha256 = '6eede5e4b43375c861072c551a61a9950304128b11ef40fbe0609826347c3987';
interface Admission {
  kind: 'aglit-customer-tart-lifetime-admitted-v1'; nonce: string; guardianPid: number; parentPid: number;
  tartPid: number; uid: number; tartStartSeconds: number; tartStartMicros: number; configurationSha256: string; transportPid?:number;sessionId?:string;warmHostHandoffVersion?:1;
}
export interface CustomerTartLifetimeContext {
  kind:'aglit-customer-tart-lifetime-context-v1'; catalogPath:string; catalogSha256:string;
  originalBundle:string; tartExecutable:string; endpoint:string; sessionId:string; bootSessionUuid:string; enrollmentSha256:string; guestStateSha256:string; rootEmployeeId:string;
}
export interface CustomerTartUpdateTarget {sourceCommit:string;version:string}
export interface CustomerTartUpdatePreservation {bootSessionUuid:string;enrollmentSha256:string;guestStateSha256:string;rootEmployeeId:string}
export interface CustomerTartWarmTarget extends CustomerTartUpdateTarget {requestId:string;receiptSha256:string}
export interface CustomerTartWarmStatus {kind:'aglit-customer-tart-lifetime-warm-status-v1';nonce:string;requestId:string;sessionId:string;phase:'prepared'|'standby'|'committed'|'active'|'aborted';receiptSha256:string;candidatePid:number|null;candidateSeconds:number|null;candidateMicros:number|null}
export type CustomerTartLifetimeObservation = Readonly<Pick<Admission,'guardianPid'|'tartPid'|'tartStartSeconds'|'tartStartMicros'>>;
export interface CustomerTartLifetimeOptions {
  helper:string; tartExecutable:string; cloneDirectory:string; configurationSha256:string; vmId:string; catalogSha256:string;
  signal:AbortSignal; assertLive():Promise<void>; onOwnedChild(child:ChildProcess):void;
  onAdmission?(value:CustomerTartLifetimeObservation):void;
  onDiagnostic?(value:Readonly<LifetimeDiagnostic>):void;
}
/** The continuation still owns a real helper child. Only its native guardian
 * owns Tart; a persisted PID or public discovery file never creates authority. */
export class CustomerTartLifetime {
  private value?:Readonly<Admission>;
  private contextValue?:Readonly<CustomerTartLifetimeContext>;
  private closed=false;
  private held=false;
  private arming=false;
  private detached=false;
  private stopping?:Promise<void>;
  private lease?:ReturnType<typeof setInterval>;
  private checking=false;
  private awaiting?:{definition:keyof typeof schema.$defs;resolve(value:Record<string,unknown>):void;reject(error:Error):void};
  private warmSession?:string;
  private warmReceipt?:string;
  private warmReady=false;
  private warmWait?:{resolve():void;reject(error:Error):void};
  private readonly complete:Promise<void>;
  private readonly abort=()=>{void this.stop().catch(()=>undefined);};
  private constructor(readonly child:ChildProcess,private readonly options:CustomerTartLifetimeOptions,
    private readonly nonce:string,private readonly continuing:boolean,private warmRequestId?:string) {
    admitted.add(this);this.held=continuing;
    this.complete=new Promise(resolve=>child.once('close',()=>{this.closed=true;this.awaiting?.reject(unavailable());this.warmWait?.reject(unavailable());resolve();}));
    child.on('error',this.abort);child.stdin?.on('error',this.abort);
    options.signal.addEventListener('abort',this.abort,{once:true});
  }
  static start(options:CustomerTartLifetimeOptions){return this.open(options,false);}
  static startRetained(options:CustomerTartLifetimeOptions){return this.open(options,false,undefined,true);}
  static continueUpdate(options:CustomerTartLifetimeOptions){return this.open(options,true);}
  static standbyUpdate(options:CustomerTartLifetimeOptions,requestId:string){return this.open(options,true,requestId);}
  private static async open(options:CustomerTartLifetimeOptions,continuing:boolean,warmRequestId?:string,retained=false):Promise<CustomerTartLifetime> {
    await options.assertLive();const nonce=randomBytes(32).toString('hex');
    const input=warmRequestId?{kind:'aglit-customer-tart-lifetime-warm-continue-v1',nonce,cloneDirectory:options.cloneDirectory,configurationSha256:options.configurationSha256,vmId:options.vmId,requestId:warmRequestId}:continuing?{kind:'aglit-customer-tart-lifetime-continue-v1',nonce,cloneDirectory:options.cloneDirectory,configurationSha256:options.configurationSha256,vmId:options.vmId}:
      {kind:retained?'aglit-customer-tart-lifetime-launch-retained-v1':'aglit-customer-tart-lifetime-launch-v1',nonce,tartExecutable:options.tartExecutable,cloneDirectory:options.cloneDirectory,configurationSha256:options.configurationSha256,vmId:options.vmId,catalogSha256:options.catalogSha256};
    validateCustomerMacFactorySourceValue(input,warmRequestId?schema.$defs.warmContinuation:continuing?schema.$defs.continuation:retained?schema.$defs.retainedLaunch:schema.$defs.launch);
    if(options.signal.aborted)throw unavailable();
    const child=spawn(options.helper,[warmRequestId?'--standby-private':continuing?'--continue-private':retained?'--launch-retained-private':'--launch-private'],{cwd:'/',detached:true,stdio:['pipe','pipe','pipe','pipe','pipe','pipe'],
      env:{PATH:'/usr/bin:/bin:/usr/sbin:/sbin',HOME:os.homedir(),USER:os.userInfo().username,LOGNAME:os.userInfo().username,LANG:'en_US.UTF-8',LC_ALL:'en_US.UTF-8'}});
    const lifetime=new CustomerTartLifetime(child,options,nonce,continuing,warmRequestId);
    let diagnostic:LifetimeDiagnostic|undefined,diagnosticBytes=Buffer.alloc(0),diagnosticClosed=false;
    // Signed-helper stderr is not a log transport. Admit one complete closed
    // enum frame only; malformed, oversized and native text are never forwarded.
    const readDiagnostic=(bytes:Buffer)=>{
      try{
        if(diagnosticClosed)return;
        if(diagnosticBytes.length+bytes.length>1024){diagnosticClosed=true;return;}
        const next=Buffer.concat([diagnosticBytes,bytes]);diagnosticBytes.fill(0);diagnosticBytes=next;
        const end=next.indexOf(10);if(end<0)return;
        diagnosticClosed=true;if(end!==next.length-1)return;
        const value=parseFactoryJson(next.subarray(0,end).toString('utf8'));
        validateCustomerMacFactorySourceValue(value,diagnosticSchema);
        const input=value as LifetimeDiagnostic;
        diagnostic=Object.freeze({kind:input.kind,phase:input.phase,errorClass:input.errorClass});
        process.stderr.write(JSON.stringify(diagnostic)+'\n');
        options.onDiagnostic?.(diagnostic);
      }catch{/* No native/error text is eligible for diagnostics. */}
      finally{bytes.fill(0);if(diagnosticClosed){diagnosticBytes.fill(0);diagnosticBytes=Buffer.alloc(0);}}
    };
    child.stderr?.on('data',readDiagnostic);
    child.once('close',()=>{child.stderr?.removeListener('data',readDiagnostic);diagnosticBytes.fill(0);diagnosticBytes=Buffer.alloc(0);});
    let timer:ReturnType<typeof setTimeout>|undefined,buffer=Buffer.alloc(0),contextBuffer=Buffer.alloc(0);
    try {
      options.onOwnedChild(child);
      const received=new Promise<Admission>((resolve,reject)=>{
        const stream=child.stdio[3] as Readable;
        child.once('close',()=>reject(unavailable()));stream.once('error',()=>reject(unavailable()));
        stream.on('data',(bytes:Buffer)=>{
          try {
            if(buffer.length+bytes.length>8192)throw unavailable();buffer=Buffer.concat([buffer,bytes]);
            let end:number;
            while((end=buffer.indexOf(10))>=0){
              const value=parseFactoryJson(buffer.subarray(0,end).toString('utf8'));buffer=buffer.subarray(end+1);
              if(!lifetime.value){
                validateCustomerMacFactorySourceValue(value,warmRequestId?schema.$defs.warmStandby:continuing?schema.$defs.continuedAdmission:schema.$defs.admission);
                const actual=value as Admission;
                if(actual.nonce!==nonce||actual.parentPid!==process.pid||actual.uid!==process.getuid?.()||actual.configurationSha256!==options.configurationSha256||
                    (continuing?actual.transportPid!==child.pid:actual.guardianPid!==child.pid)||actual.tartPid===child.pid||warmRequestId&&(value as Record<string,unknown>).requestId!==warmRequestId)throw unavailable();
                lifetime.value=Object.freeze(actual);resolve(actual);
              }else{
                if(warmRequestId&&(value as Record<string,unknown>).kind==='aglit-customer-tart-lifetime-warm-active-v1'){
                  validateCustomerMacFactorySourceValue(value,schema.$defs.warmActive);const actual=value as Record<string,unknown>;
                  if(actual.nonce!==nonce||actual.requestId!==warmRequestId||actual.sessionId!==lifetime.value.sessionId||lifetime.warmReady)throw unavailable();
                  lifetime.warmReady=true;lifetime.warmWait?.resolve();continue;
                }
                const waiting=lifetime.awaiting;if(!waiting)throw unavailable();
                validateCustomerMacFactorySourceValue(value,schema.$defs[waiting.definition]);
                const actual=value as Record<string,unknown>;
                if(actual.nonce!==nonce)throw unavailable();lifetime.awaiting=undefined;waiting.resolve(actual);
              }
            }
          }catch{lifetime.awaiting?.reject(unavailable());lifetime.abort();reject(unavailable());}finally{bytes.fill(0);}
        });
      });
      const context=continuing?new Promise<void>((resolve,reject)=>{
        const stream=(child.stdio as ReadonlyArray<Readable|NodeJS.WritableStream|null|undefined>)[5] as Readable;
        stream.once('error',()=>reject(unavailable()));child.once('close',()=>reject(unavailable()));
        stream.on('data',(bytes:Buffer)=>{try{
          if(lifetime.contextValue||contextBuffer.length+bytes.length>8192)throw unavailable();contextBuffer=Buffer.concat([contextBuffer,bytes]);
          const end=contextBuffer.indexOf(10);if(end<0)return;if(end!==contextBuffer.length-1)throw unavailable();
          const value=parseFactoryJson(contextBuffer.subarray(0,end).toString('utf8'));validateCustomerMacFactorySourceValue(value,schema.$defs.context);
          const actual=value as CustomerTartLifetimeContext;
          if(actual.catalogSha256!==options.catalogSha256||actual.catalogPath!==actual.originalBundle+'/Contents/Resources/customer-mac-factory.json')throw unavailable();
          lifetime.contextValue=Object.freeze(actual);resolve();
        }catch{lifetime.abort();reject(unavailable());}finally{bytes.fill(0);}});
      }):Promise.resolve();
      void context.catch(()=>undefined);
      if(lifetime.stopping||options.signal.aborted||child.exitCode!==null||child.signalCode!==null)throw unavailable();
      child.stdin!.write(JSON.stringify(input)+'\n');const [actual]=await Promise.race([Promise.all([received,context]),new Promise<never>((_resolve,reject)=>{timer=setTimeout(()=>reject(unavailable()),20000);})]);await lifetime.assertLive();
      options.onAdmission?.(Object.freeze({guardianPid:actual.guardianPid,tartPid:actual.tartPid,tartStartSeconds:actual.tartStartSeconds,tartStartMicros:actual.tartStartMicros}));
      if(!continuing)lifetime.startLease();return lifetime;
    }catch{try{await lifetime.stop();}catch{throw unavailable(diagnostic);}throw unavailable(diagnostic);}
    finally{clearTimeout(timer);buffer.fill(0);contextBuffer.fill(0);}
  }
  private startLease(){
    this.lease=setInterval(()=>{
      if(this.checking||this.stopping||this.closed||this.held)return;this.checking=true;
      void this.assertLive().then(()=>this.send({kind:'aglit-customer-tart-lifetime-lease-v1',nonce:this.nonce},'lease')).catch(this.abort).finally(()=>{this.checking=false;});
    },2000);this.lease.unref();
  }
  private send(value:unknown,definition:keyof typeof schema.$defs){
    validateCustomerMacFactorySourceValue(value,schema.$defs[definition]);
    if(this.detached||this.closed||this.stopping||(this.child.stdin?.writableLength??0)>2048)throw unavailable();
    this.child.stdin!.write(JSON.stringify(value)+'\n');
  }
  private async exchange(definition:keyof typeof schema.$defs,send:()=>void):Promise<Record<string,unknown>>{
    if(this.awaiting)throw unavailable();let timer:ReturnType<typeof setTimeout>|undefined;
    try{return await new Promise((resolve,reject)=>{
      this.awaiting={definition,resolve,reject};timer=setTimeout(()=>reject(unavailable()),8000);
      try{send();}catch{reject(unavailable());}
    });}finally{clearTimeout(timer);this.awaiting=undefined;}
  }
  /** No new normal lease until all original catalog/guest/viewer admission has
   * succeeded. Failed startup closes only the proxy and leaves native hold. */
  async completeContinuation(){
    if(!this.continuing||!this.held||!this.contextValue)throw unavailable();await this.assertLive();
    const actual=await this.exchange('active',()=>this.send({kind:'aglit-customer-tart-lifetime-lease-v1',nonce:this.nonce},'lease'));
    if(actual.sessionId!==this.contextValue.sessionId)throw unavailable();this.send({kind:'aglit-customer-tart-lifetime-lease-v1',nonce:this.nonce},'lease');this.held=false;this.startLease();await this.assertLive();
  }
  async prepareUpdate(target:CustomerTartUpdateTarget,preservation:CustomerTartUpdatePreservation,assertAdmission:()=>Promise<void>){
    if(this.held||this.arming)throw unavailable();await this.assertLive();
    const frame={kind:'aglit-customer-tart-lifetime-update-v1',nonce:this.nonce,nextSourceCommit:target.sourceCommit,nextVersion:target.version,...preservation};
    validateCustomerMacFactorySourceValue(frame,schema.$defs.updateArm);await assertAdmission();
    // An uncertain native acknowledgement is not permission to arm again. Keep
    // ordinary leases alive until a positive hold; the native guardian decides.
    if(this.held||this.arming)throw unavailable();this.arming=true;
    const actual=await this.exchange('updateAck',()=>this.send(frame,'updateArm'));
    if(actual.nextSourceCommit!==target.sourceCommit||actual.nextVersion!==target.version||actual.guardianPid!==this.guardianPid||actual.tartPid!==this.tartPid)throw unavailable();
    this.held=true;clearInterval(this.lease);return Object.freeze({kind:'aglit-customer-tart-update-preservation-v1',guardianPid:this.guardianPid,tartPid:this.tartPid,nextSourceCommit:target.sourceCommit,nextVersion:target.version,sessionId:actual.sessionId,endpoint:actual.endpoint,configurationSha256:actual.configurationSha256,vmId:actual.vmId,cloneDirectory:actual.cloneDirectory});
  }
  supportsWarmHostUpdate(){return admitted.has(this)&&this.value?.warmHostHandoffVersion===1&&!this.closed&&!this.detached;}
  async prepareWarmUpdate(target:CustomerTartWarmTarget,preservation:CustomerTartUpdatePreservation,assertAdmission:()=>Promise<void>){
    if(!this.supportsWarmHostUpdate()||this.held||this.arming||this.warmRequestId)throw unavailable();await this.assertLive();
    const frame={kind:'aglit-customer-tart-lifetime-warm-prepare-v1',nonce:this.nonce,nextSourceCommit:target.sourceCommit,nextVersion:target.version,requestId:target.requestId,receiptSha256:target.receiptSha256,...preservation};
    validateCustomerMacFactorySourceValue(frame,schema.$defs.warmPrepare);await assertAdmission();
    this.warmRequestId=target.requestId;this.warmReceipt=target.receiptSha256;this.arming=true;
    const actual=await this.exchange('warmPrepared',()=>this.send(frame,'warmPrepare'));
    if(actual.requestId!==target.requestId||actual.receiptSha256!==target.receiptSha256||actual.nextSourceCommit!==target.sourceCommit||actual.nextVersion!==target.version||actual.guardianPid!==this.guardianPid||actual.tartPid!==this.tartPid)throw unavailable();
    this.warmSession=actual.sessionId as string;this.held=true;clearInterval(this.lease);return Object.freeze(actual);
  }
  async warmStatus():Promise<Readonly<CustomerTartWarmStatus>>{
    if(!this.warmRequestId||!this.warmSession||this.continuing||this.closed||this.detached||this.stopping)throw unavailable();
    const actual=await this.exchange('warmStatusReply',()=>this.send({kind:'aglit-customer-tart-lifetime-warm-status-v1',nonce:this.nonce,requestId:this.warmRequestId,sessionId:this.warmSession},'warmStatus')) as unknown as CustomerTartWarmStatus;
    if(actual.requestId!==this.warmRequestId||actual.sessionId!==this.warmSession||actual.receiptSha256!==this.warmReceipt||['standby','committed','active'].includes(actual.phase)&&[actual.candidatePid,actual.candidateSeconds,actual.candidateMicros].some(value=>value===null))throw unavailable();return Object.freeze(actual);
  }
  async commitWarmUpdate(candidatePid:number,readyProofSha256:string){
    const status=await this.warmStatus();if(status.phase!=='standby'||status.candidatePid!==candidatePid)throw unavailable();
    const actual=await this.exchange('warmCommitted',()=>this.send({kind:'aglit-customer-tart-lifetime-warm-commit-v1',nonce:this.nonce,requestId:this.warmRequestId,sessionId:this.warmSession,candidatePid:String(candidatePid),candidateSeconds:String(status.candidateSeconds),candidateMicros:String(status.candidateMicros),readyProofSha256},'warmCommit'));
    if(actual.requestId!==this.warmRequestId||actual.sessionId!==this.warmSession)throw unavailable();
  }
  async abortWarmUpdate(){
    const status=await this.warmStatus();if(!['prepared','standby'].includes(status.phase))throw unavailable();
    const actual=await this.exchange('warmAborted',()=>this.send({kind:'aglit-customer-tart-lifetime-warm-abort-v1',nonce:this.nonce,requestId:this.warmRequestId,sessionId:this.warmSession},'warmAbort'));
    if(actual.requestId!==this.warmRequestId||actual.sessionId!==this.warmSession)throw unavailable();
    this.held=false;this.arming=false;this.startLease();
  }
  async waitWarmActive(){
    if(!this.continuing||!this.warmRequestId||!this.held||this.closed||this.detached)throw unavailable();if(this.warmReady)return;
    let timer:ReturnType<typeof setTimeout>|undefined;
    try{await new Promise<void>((resolve,reject)=>{this.warmWait={resolve,reject};timer=setTimeout(()=>reject(unavailable()),90000);});}finally{clearTimeout(timer);this.warmWait=undefined;}
    if(!this.warmReady||this.closed)throw unavailable();
  }
  async completeWarmContinuation(){
    await this.waitWarmActive();const requestId=this.warmRequestId!,sessionId=this.value!.sessionId!;
    const actual=await this.exchange('warmComplete',()=>this.send({kind:'aglit-customer-tart-lifetime-warm-complete-v1',nonce:this.nonce,requestId,sessionId},'warmComplete'));
    if(actual.requestId!==requestId||actual.sessionId!==sessionId)throw unavailable();
    await this.assertLive();this.send({kind:'aglit-customer-tart-lifetime-lease-v1',nonce:this.nonce},'lease');this.held=false;this.startLease();
  }
  get context(){if(!admitted.has(this)||!this.contextValue)throw unavailable();return this.contextValue;}
  get privateVnc():Readable{return this.child.stdio[4] as Readable;}
  get tartPid(){if(!admitted.has(this)||!this.value)throw unavailable();return this.value.tartPid;}
  get guardianPid(){if(!admitted.has(this)||!this.value)throw unavailable();return this.value.guardianPid;}
  async assertLive(){
    if(!admitted.has(this)||!this.value||this.stopping||this.detached||this.closed||this.options.signal.aborted||
      this.child.pid!==(this.continuing?this.value.transportPid:this.value.guardianPid)||this.child.exitCode!==null||this.child.signalCode!==null)throw unavailable();
    await this.options.assertLive();if(this.stopping||this.detached||this.closed||this.options.signal.aborted)throw unavailable();
  }
  /** Explicit native hold only. Do not waitpid/kill the original guardian: it
   * remains the real native parent of Tart while this app exits. */
  detachForUpdate(){
    if(!this.held||this.detached)throw unavailable();this.detachTransport();
  }
  private detachTransport(){
    this.detached=true;clearInterval(this.lease);
    this.options.signal.removeEventListener('abort',this.abort);this.child.removeListener('error',this.abort);
    this.child.stdin?.removeListener('error',this.abort);
    for(const stream of this.child.stdio)stream?.destroy();this.child.unref();
  }
  stop():Promise<void>{
    if(this.stopping)return this.stopping;
    if(this.held||this.arming){if(!this.detached)this.detachTransport();return Promise.resolve();}
    clearInterval(this.lease);this.options.signal.removeEventListener('abort',this.abort);
    this.stopping=(async()=>{
      let term:ReturnType<typeof setTimeout>|undefined,ceiling:ReturnType<typeof setTimeout>|undefined;
      try{
        this.child.stdin?.end();term=setTimeout(()=>{if(!this.closed&&this.child.exitCode===null&&this.child.signalCode===null)this.child.kill('SIGTERM');},500);
        await Promise.race([this.complete,new Promise<never>((_resolve,reject)=>{ceiling=setTimeout(()=>reject(unavailable()),10000);})]);
        if(this.child.signalCode!==null||(this.child.exitCode!==0&&this.child.exitCode!==2))throw unavailable();
      }finally{clearTimeout(term);clearTimeout(ceiling);}
    })();return this.stopping;
  }
}

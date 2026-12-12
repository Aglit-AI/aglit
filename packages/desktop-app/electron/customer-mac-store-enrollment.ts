import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {isIP} from 'node:net';
import type {CustomerControllerStorage} from './customer-controller-storage';
import type {MacStoreGuestRecord} from './customer-mac-store-consumer';
import type {LocalMacGuestOptions} from './local-mac-guest';
import {customerGuestSshOptions,shellQuote} from '../controller-support/customer-mac-guest-provisioning';
import {parseFactoryJson,validateCustomerMacFactorySourceValue} from '../controller-support/customer-mac-factory-contract';
import schema from '../../host-setup-shared/src/contracts/customer-mac-store-enrollment.schema.json';

type Enrollment={kind:'customer-mac-store-enrollment-v1';uid:number;installationId:string;hostBinding:string;
 nativeVmId:string;vmId:string;configurationSha256:string;guestUuid:string;enrollmentRevision:string};
type Observation={kind:'customer-mac-store-enrollment-observation-v1';guestUuid:string;guestUid:501;enrollmentRevision:string|null};
const unavailable=()=>Error('Original mini computer enrollment is unavailable; existing guest data is preserved');
const probeStages={40:'guest request or user check',41:'guest hardware identity check',42:'guest profile directory check',43:'guest owner record check',44:'guest response write'} as const;
type ProbeStage=typeof probeStages[keyof typeof probeStages]|'local SSH options check'|'SSH launch or I/O'|'SSH timeout or cancellation'|
 'no route to the guest over SSH'|
 'SSH connection, host identity or authentication'|'guest observation command'|'guest response size'|'guest response validation';
export class CustomerMacStoreEnrollmentProbeError extends Error{
 constructor(readonly stage:ProbeStage){super(unavailable().message);}
}
const namespace='customer-mac-store-guest-v1',key='native-enrollment';

/** Read-only, fixed metadata probe. It works before the public app/Node is
 * installed and emits no credentials. The enrolled SSH host key and the real
 * guest hardware UUID must both match; claimed VM IDs grant no access. */
export const customerMacStoreEnrollmentObservationProgram=String.raw`
use strict; use warnings;
my $stage=40;
eval {
my $input="";
while(1){my $n=sysread(STDIN,my $chunk,4096);defined($n) or die;last unless $n;$input.=$chunk;length($input)<=4096 or die;}
my $data=JSON::PP->new->decode($input);
ref($data) eq 'HASH' && join(',',sort keys %$data) eq 'guestUuid,hostBinding,installationId,vmId' or die;
my $uuid=qr/[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}/;
$<==501 && $data->{installationId}=~/^$uuid$/ && $data->{hostBinding}=~/^customer-mac:[a-f0-9]{64}$/ && $data->{vmId}=~/^aglit-$uuid$/ && $data->{guestUuid}=~/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/ or die;
sub command {open(my $child,'-|',@_) or die;local $/;my $out=<$child>;defined($out) && length($out)<=32768 or die;close($child) or die;return $out;}
$stage=41;
command('/usr/sbin/sysctl','-n','hw.model')=~/^VirtualMac[0-9,]+\s*$/ or die;
my $registry=command('/usr/sbin/ioreg','-rd1','-c','IOPlatformExpertDevice');
$registry=~/"IOPlatformUUID"\s*=\s*"([A-Fa-f0-9-]{36})"/ && lc($1) eq $data->{guestUuid} or die;
$stage=42;
my $home=$ENV{HOME};defined($home) && realpath($home) eq $home or die;
my $root="$home/Library/Application Support/Aglit Customer Guest/profile";
my $missing=0;
for my $dir ("$home/Library","$home/Library/Application Support","$home/Library/Application Support/Aglit Customer Guest",$root){
 my @st=lstat($dir);if(!@st){$! == ENOENT or die;$missing=1;last;}
 S_ISDIR($st[2]) && $st[4]==$< && !($st[2]&022) && realpath($dir) eq $dir or die;
 if($dir eq $root || $dir eq "$home/Library/Application Support/Aglit Customer Guest"){!($st[2]&077) or die;}
}
my $revision;
$stage=43;
unless($missing){
 my $file="$root/native-local-owner.json";my @named=lstat($file);
 if(!@named){$! == ENOENT or die;
  for my $name ('mac-model-selection.json','provider-account-copies','customer-model-transport.json'){
   my @state=lstat("$root/$name");!@state && $! == ENOENT or die;
  }
 }else{
  sub stamp{return join(':',@_[0,1,2,3,4,7],sprintf('%.9f:%.9f',$_[9],$_[10]));}
  sub admitted{return @_==13 && S_ISREG($_[2]) && ($_[2]&07777)==0600 && $_[3]==1 && $_[4]==$< && $_[7]>0 && $_[7]<=4096;}
  admitted(@named) && realpath($file) eq $file or die;
  sysopen(my $held,$file,O_RDONLY|O_NOFOLLOW) or die;my @opened=stat($held);
  admitted(@opened) && stamp(@opened) eq stamp(@named) or die;
  my $bytes='';while(1){my $n=sysread($held,my $chunk,4096);defined($n) or die;last unless $n;$bytes.=$chunk;length($bytes)<=4096 or die;}
  length($bytes)==$opened[7] && stamp(stat($held)) eq stamp(@opened) && stamp(lstat($file)) eq stamp(@opened) or die;
  close($held) or die;my $owner=JSON::PP->new->decode($bytes);
  ref($owner) eq 'HASH' && join(',',sort keys %$owner) eq 'enrollmentRevision,guestUid,hostBinding,installationId,kind,vmId' &&
   $owner->{kind} eq 'customer-local-guest-owner-v1' && $owner->{guestUid}==$< &&
   $owner->{installationId} eq $data->{installationId} && $owner->{hostBinding} eq $data->{hostBinding} && $owner->{vmId} eq $data->{vmId} && $owner->{enrollmentRevision}=~/^$uuid$/ or die;
  $revision=$owner->{enrollmentRevision};
 }
}
$stage=44;
print JSON::PP->new->canonical->encode({kind=>'customer-mac-store-enrollment-observation-v1',guestUuid=>$data->{guestUuid},guestUid=>0+$<,enrollmentRevision=>$revision}) or die;
1;
} or exit $stage;
`;

export async function readCustomerMacStoreEnrollment(deps:{options:Readonly<LocalMacGuestOptions>;guestIp:string;guestUuid:string;
 installationId:string;hostBinding:string;signal:AbortSignal;assertLive():Promise<void>}):Promise<Observation>{
 await deps.assertLive();deps.signal.throwIfAborted();
 if(isIP(deps.guestIp)!==4||!(deps.guestIp.startsWith('10.')||deps.guestIp.startsWith('192.168.'))||deps.options.sshUser!=='admin')throw new CustomerMacStoreEnrollmentProbeError('local SSH options check');
 const signal=AbortSignal.any([deps.signal,AbortSignal.timeout(30000)]);
 const raw=await new Promise<string>((resolve,reject)=>{
  const command='/usr/bin/perl -MJSON::PP -MCwd=realpath -MFcntl=O_RDONLY,O_NOFOLLOW,S_ISREG,S_ISDIR -MTime::HiRes=stat,lstat -MErrno=ENOENT -e '+shellQuote(customerMacStoreEnrollmentObservationProgram);
  const child=spawn('/usr/bin/ssh',[...customerGuestSshOptions(deps.options), 'admin@'+deps.guestIp,command],{stdio:['pipe','pipe','pipe']});
  let output='',diagnostic='',failure:ProbeStage|undefined,kill:NodeJS.Timeout|undefined;
  const stop=(stage:ProbeStage)=>{failure??=stage;child.kill('SIGTERM');kill??=setTimeout(()=>child.kill('SIGKILL'),2000);};
  const abort=()=>stop('SSH timeout or cancellation');
  signal.addEventListener('abort',abort,{once:true});if(signal.aborted)abort();
  const ioError=()=>stop('SSH launch or I/O');
  child.on('error',ioError);child.stdin.on('error',ioError);child.stdout.on('data',bytes=>{output+=bytes.toString();if(Buffer.byteLength(output)>4096)stop('guest response size');});
  // Bounded SSH client diagnostics only classify the failure; they are never logged or returned.
  child.stderr.on('data',bytes=>{if(diagnostic.length<2048)diagnostic+=bytes.toString().slice(0,2048-diagnostic.length);});
  child.once('close',code=>{
   if(kill)clearTimeout(kill);signal.removeEventListener('abort',abort);
   if(!failure&&!signal.aborted&&code===0){resolve(output);return;}
   const stage=code===255?(/No route to host/i.test(diagnostic)?'no route to the guest over SSH':'SSH connection, host identity or authentication'):probeStages[code as keyof typeof probeStages];
   reject(new CustomerMacStoreEnrollmentProbeError(failure??stage??'guest observation command'));
  });
  child.stdin.end(JSON.stringify({installationId:deps.installationId,hostBinding:deps.hostBinding,vmId:deps.options.vmId,guestUuid:deps.guestUuid}));
 });
 await deps.assertLive();
 try{
  const value=parseFactoryJson(raw);validateCustomerMacFactorySourceValue(value,schema.$defs.observation);
  const observation=value as Observation;if(observation.guestUuid!==deps.guestUuid)throw unavailable();return Object.freeze(observation);
 }catch{throw new CustomerMacStoreEnrollmentProbeError('guest response validation');}
}

/** Preserve one revision across Host processes. The probe is an admitted native
 * capability supplied by custody, never a renderer observation or health claim. */
export async function stableCustomerMacStoreEnrollment(deps:{record:Readonly<MacStoreGuestRecord>;storage:CustomerControllerStorage;expectedRevision?:string;
 assertLive():Promise<void>;observe():Promise<Observation>}):Promise<Readonly<Enrollment>>{
 const record=deps.record,binding={kind:'customer-mac-store-enrollment-v1' as const,uid:record.owner.uid,
  installationId:record.owner.installationId,hostBinding:record.owner.hostBinding,nativeVmId:record.nativeVmId,vmId:record.vmId,
  configurationSha256:record.configurationSha256,guestUuid:record.bootstrapReceipt?.actualGuestUuid};
 validateCustomerMacFactorySourceValue({...binding,enrollmentRevision:'00000000-0000-4000-8000-000000000000'},schema);
 if(record.state!=='enrolled'||record.vmId!=='aglit-'+record.nativeVmId)throw unavailable();
 await deps.assertLive();const previous=await deps.storage.get<unknown>(namespace,key);
 if(deps.expectedRevision!==undefined && (previous==null || (previous as Enrollment).enrollmentRevision!==deps.expectedRevision))throw unavailable();
 if(previous!=null){validateCustomerMacFactorySourceValue(previous,schema);if(Object.entries(binding).some(([k,v])=>(previous as unknown as Record<string,unknown>)[k]!==v))throw unavailable();}
 const observed=await deps.observe();validateCustomerMacFactorySourceValue(observed,schema.$defs.observation);await deps.assertLive();
 if(observed.guestUuid!==binding.guestUuid||previous!=null&&observed.enrollmentRevision!==null&&observed.enrollmentRevision!==(previous as Enrollment).enrollmentRevision)throw unavailable();
 const value=(previous??{...binding,enrollmentRevision:observed.enrollmentRevision??randomUUID()}) as Enrollment;
 validateCustomerMacFactorySourceValue(value,schema);
 if(previous==null){if(await deps.storage.get(namespace,key)!=null)throw unavailable();await deps.assertLive();await deps.storage.put(namespace,key,value);}
 await deps.assertLive();if(JSON.stringify(await deps.storage.get(namespace,key))!==JSON.stringify(value))throw unavailable();
 return Object.freeze({...value});
}

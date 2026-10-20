import path from 'node:path';
import {app,safeStorage} from 'electron';
import {parseCustomerManagedWindowsFactorySelector,parseCustomerManagedWindowsFactoryPlan,parseCustomerManagedWindowsFactoryWindowsLicenseAcknowledgment,
 type CustomerManagedWindowsFactorySelector} from '../../host-setup-shared/src/contracts/customer-managed-windows-factory';
import {isCustomerHostRuntime} from './customer-host-runtime';
import {isPrivateCustomerProfile} from './customer-host-package';
import {inspectCustomerHostPlatform} from './customer-host-platform';
import {readCustomerWindowsNativeFacts} from './customer-windows-native';
import {CUSTOMER_WINDOWS_ISO_SHA256} from './customer-windows-acquisition';
import {createCustomerWindowsSetup} from './customer-windows-setup';
import {runCustomerWindowsVerification} from './customer-windows-guest-custody';
import {openCustomerManagedWindowsFactoryPlan} from './customer-windows-managed-factory-plan';

const flag='--aglit-managed-windows-employee-prepare';
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
export function managedWindowsEmployeePrepareArgument(argv:readonly string[]):Readonly<CustomerManagedWindowsFactorySelector>|null{
 const values=argv.filter(value=>value.startsWith(flag));if(!values.length)return null;
 if(values.length!==1||!values[0].startsWith(flag+'='))throw Error('One closed Windows employee preparation selector required');
 const encoded=values[0].slice(flag.length+1);
 if(encoded.length>2048||!/^[A-Za-z0-9_-]+$/.test(encoded))throw Error('Canonical Windows employee preparation selector required');
 const bytes=Buffer.from(encoded,'base64url');if(bytes.toString('base64url')!==encoded)throw Error('Canonical Windows employee preparation selector required');
 const value=JSON.parse(bytes.toString('utf8'));if(JSON.stringify(value)!==bytes.toString('utf8'))throw Error('Closed canonical Windows employee preparation selector required');
 return parseCustomerManagedWindowsFactorySelector(value);
}
function pause(signal:AbortSignal):Promise<void>{
 signal.throwIfAborted();return new Promise((resolve,reject)=>{
  const aborted=()=>{clearTimeout(timer);reject(signal.reason??Error('Original Windows preparation cancelled'));};
  const timer=setTimeout(()=>{signal.removeEventListener('abort',aborted);resolve();},5000);
  signal.addEventListener('abort',aborted,{once:true});if(signal.aborted)aborted();
 });
}

/** Main-only headless entry. The caller first owns the exclusive Electron lock.
 * Native custody admits the original host, source, absent retired UUID, media
 * and separate human Windows-license acknowledgment before factory effects.
 * This never downloads, installs an engine, activates a Desktop, configures a
 * model/account or returns a guest credential. */
export async function prepareManagedWindowsEmployee(value:unknown){
 const selector=parseCustomerManagedWindowsFactorySelector(value);
 if(process.platform!=='win32'||process.arch!=='x64'||!app.isReady()||!app.hasSingleInstanceLock()||!isCustomerHostRuntime()||
  !isPrivateCustomerProfile(app.getPath('userData'))||!safeStorage.isEncryptionAvailable())throw Error('Exclusive installed original Windows preparation owner required');
 const held=await openCustomerManagedWindowsFactoryPlan(selector);
 let setup:ReturnType<typeof createCustomerWindowsSetup>|undefined;
 const cancelled=()=>setup?.cancel();held.signal.addEventListener('abort',cancelled,{once:true});
 try{
  const plan=parseCustomerManagedWindowsFactoryPlan(held.plan);
  if(plan.operationId!==selector.operationId||plan.image.sha256!==CUSTOMER_WINDOWS_ISO_SHA256)throw Error('Reviewed original Windows preparation image required');
  parseCustomerManagedWindowsFactoryWindowsLicenseAcknowledgment(held.licenseAcknowledgment,plan);
  const programData=await runCustomerWindowsVerification("[Console]::Write([Environment]::GetFolderPath('CommonApplicationData'))");
  if(!path.win32.isAbsolute(programData)||path.win32.normalize(programData)!==programData)throw Error('Canonical native preparation directory required');
  const expectedImage=path.win32.join(programData,'Aglit AI Host Controller','managed','employee-prepares',plan.operationId,'windows11.iso');
  if(held.imagePath!==expectedImage)throw Error('Fixed protected Windows preparation image required');
  const assertRuntime=()=>{if(!isCustomerHostRuntime()||!app.hasSingleInstanceLock())throw Error('Original installed preparation owner unavailable');held.signal.throwIfAborted();held.assertLive();};
  const assertOriginal=async()=>{
   assertRuntime();const facts=await readCustomerWindowsNativeFacts();
   if(facts.sid!==plan.runtimeSid||facts.hostBinding!==plan.hostBinding)throw Error('Original Windows preparation host and account required');
   const platform=await inspectCustomerHostPlatform();
   if(!platform.supported||platform.os!=='windows'||platform.preparation!=='ready')throw Error('Qualified original Windows platform required');
   assertRuntime();
  };
  await assertOriginal();
  let createdVmId:string|undefined;
  setup=createCustomerWindowsSetup({profile:app.getPath('userData'),protectedStorage:safeStorage,assertRuntime,
   selectWindowsIso:async()=>{await assertOriginal();return held.imagePath;},
   assertConsent:async(action,vmId)=>{
    await assertOriginal();parseCustomerManagedWindowsFactoryWindowsLicenseAcknowledgment(held.licenseAcknowledgment,plan);
    if(action==='create-mini-computer'&&vmId&&uuid.test(vmId)&&vmId!==plan.originalVmId&&!createdVmId){createdVmId=vmId;return;}
    if((action==='install-windows-in-mini-computer'||action==='open-mini-computer')&&vmId===createdVmId&&createdVmId)return;
    throw Error('Only the admitted new Windows preparation lifecycle is authorized');
   },
   launchVendorInstaller:async()=>{throw Error('Headless preparation cannot install an engine');},
   openExternal:async()=>{throw Error('Headless preparation cannot acquire media');},
  });
  const before=await setup.getState();
  if(!before.platform.supported||before.platform.os!=='windows'||before.platform.preparation!=='ready'||before.engine!=='ready'||before.vm.state!=='new'||before.vm.vmId||before.configurationAvailable)throw Error('Fresh qualified original Windows factory required');
  await assertOriginal();const created=await setup.createVm();
  if(!created||created.vmId!==createdVmId||created.vmId===plan.originalVmId||created.state!=='setup')throw Error('Actual new native Windows preparation required');
  const deadline=Date.now()+45*60*1000;
  for(;;){
   await assertOriginal();
   const state=await setup.getState();
   if(state.vm.vmId!==created.vmId||!['setup','enrolled'].includes(state.vm.state)||state.vm.configuration||state.configurationAvailable)throw Error('Original unactivated preparation guest required');
   try{await setup.enrollVm();break;}
   catch(error){
    // This fixed native transport deliberately hides guest stderr. Retry only
    // its unavailable-operation category while Windows finishes installing;
    // malformed owner/source/platform/consent failures remain terminal.
    assertRuntime();if(!(error instanceof Error)||error.message!=='Mini computer operation failed; existing machines preserved'||Date.now()>=deadline)throw error;
    await pause(held.signal);
   }
  }
  await assertOriginal();const connection=await setup.getConnection(),enrollment=connection.enrollment;
  if(enrollment.kind!=='customer-windows-local-guest-owner-v1'||enrollment.hostBinding!==plan.hostBinding||enrollment.vmId!=='aglit-'+created.vmId||enrollment.guestHardwareId!==created.vmId||!uuid.test(enrollment.installationId)||!uuid.test(enrollment.enrollmentRevision)||!/^S-1-5-21-(\d+-){3}\d+$/.test(enrollment.guestSid))throw Error('Actual native prepared guest enrollment required');
  const after=await setup.getState();if(after.vm.state!=='enrolled'||after.vm.vmId!==created.vmId||after.vm.configuration||after.configurationAvailable)throw Error('Actual unactivated native enrollment required');
  await assertOriginal();
  return Object.freeze({version:1,kind:'aglit-managed-windows-employee-prepare-observed-v1',operationId:plan.operationId,deviceId:plan.deviceId,originalVmId:plan.originalVmId,enrollment:Object.freeze({...enrollment})});
 }finally{held.signal.removeEventListener('abort',cancelled);setup?.cancel();await held.close();}
}

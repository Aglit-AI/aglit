import fs from 'node:fs';
import path from 'node:path';
import { computerIdPattern, type VmComputer } from '../api/src/services/computers/model';
import { unavailableVm, type VmModule, type VmResult, type VmObservation } from '../api/src/services/computers/vm';
import { createCustomerControllerStorage } from './customer-controller-storage';
import { NativeCustomerMacGuestAuthority } from './customer-mac-guest-authority';
import { createCustomerLocalOsOwner } from './customer-local-os-owner';
import { CustomerMacStoreEnrollmentProbeError } from './customer-mac-store-enrollment';
import { LocalMacGuestController } from './local-mac-guest';
import { CustomerMacStoreCustody } from './customer-mac-store-custody';
import { admitDesktopMacVmRuntime, hasLiveMacVmEngine } from './customer-mac-store-runtime';
import { describeVmErrorChain, userFacingVmMessage, VmUserFacingError } from './vm-error-chain';
import { customerGuestAppInstallStepMessage } from '../../host-setup-shared/src/contracts/customer-guest-app-install-failure';

const namespace = 'customer-mac-store-guest-v1';
const bootstrapKey = 'desktop-runtime-ready';
const permissionsKey = 'desktop-guest-permissions-ready';
const unavailable = () => unavailableVm('darwin');
const success = <T>(value:T):VmResult<T> => ({ok:true,value});
const failed = (reason:string):Extract<VmResult,{ok:false}> => ({ok:false,code:'engine-failed',reason});

function privateDirectory(directory:string, create=false):boolean {
  if(create)try{fs.mkdirSync(directory,{mode:0o700});}catch(error){if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error;}
  let value:fs.Stats;
  try{value=fs.lstatSync(directory);}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return false;throw error;}
  if(!value.isDirectory()||value.isSymbolicLink()||value.uid!==process.getuid?.()||(value.mode&0o077)||fs.realpathSync(directory)!==directory)
    throw Error('Original private Desktop VM profile required');
  return true;
}

/** Native setup records are per catalog computer, separate from its disks and
 * from every Store profile. Accounts belong exclusively to the guest. */
export function createDesktopMacVmModule(input:{profile:string;version:string;assertRuntime():void}):VmModule {
  const root=path.join(input.profile,'computers','mac-native-v1');
  let admitted:ReturnType<typeof admitDesktopMacVmRuntime>|undefined;
  const admit=()=>admitted??=admitDesktopMacVmRuntime(input.version).catch(error=>{admitted=undefined;throw error;});
  type Context = {
    custody: CustomerMacStoreCustody;
    controller: LocalMacGuestController;
    storage: ReturnType<typeof createCustomerControllerStorage>;
    ready(): Promise<boolean>;
  };
  const contexts=new Map<string,Context>();

  async function open(computer:VmComputer,create=false):Promise<Context|null> {
    input.assertRuntime();
    const runtime=await admit();
    const directory=path.join(root,computer.id);
    if(computer.platform!=='darwin'||!computerIdPattern.test(computer.id)||path.dirname(directory)!==root)throw Error('Original Desktop VM identity required');
    const catalog=path.dirname(root);
    if(!privateDirectory(catalog)||!privateDirectory(root,create)||!privateDirectory(directory,create))return null;
    const previous=contexts.get(computer.id);
    if(previous)return previous;
    if (!create && (!fs.existsSync(path.join(directory,'controller-setup-v1')) ||
        !fs.existsSync(path.join(directory,'customer-local-owner','installation-id')))) return null;
    const original=fs.lstatSync(directory);
    const live=()=>{
      input.assertRuntime();
      if(!privateDirectory(directory))throw Error('Original Desktop VM profile missing');
      const observed=fs.lstatSync(directory);
      if(original.ino!==observed.ino||original.dev!==observed.dev)throw Error('Original Desktop VM profile changed');
    };
    const storage=createCustomerControllerStorage(directory,live,runtime);
    const localPrincipal=createCustomerLocalOsOwner(directory,live);
    const ready=async()=>await storage.get(namespace,bootstrapKey)===`aglit-${computer.id}`;
    const custody=new CustomerMacStoreCustody({profile:directory,appBundle:path.resolve(process.resourcesPath,'../..'),storage,
      catalogId:computer.id,localPrincipal,assertRuntime:live,configurationReady:ready,configurationComplete:ready},runtime);
    const controller=new LocalMacGuestController(undefined,new NativeCustomerMacGuestAuthority(custody));
    const context={custody,controller,storage,ready};
    contexts.set(computer.id,context);
    return context;
  }

  async function inspect(computer:VmComputer):Promise<VmResult<VmObservation>> {
    const runtime=await admit().catch(()=>null);
    if(!runtime)return unavailable();
    try{
      const context=await open(computer);
      if(!context){
        // A missing catalog profile is not proof that a partial allocation did not happen.
        try{fs.lstatSync(path.join(runtime.vmRoot,computer.id));return success('unresolved');}
        catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return success('unallocated');throw error;}
      }
      const state=await context.custody.inspectDesktop();
      if(state==='unallocated'||state==='unresolved')return success(state);
      if(state==='setup-stopped')return success(state);
      return success(await context.ready()?state:state==='stopped'?'setup-stopped':'setup-running');
    }catch(error){
      console.warn(`[Desktop macOS VM] Inspect failed: ${describeVmErrorChain(error)}`);
      return success('unresolved');
    }
  }

  async function connect(computer:VmComputer,provision:boolean):Promise<VmResult> {
    let stage = 'open profile';
    const started = Date.now();
    const label = `[Desktop macOS VM] ${computer.id.slice(0, 8)}`;
    const elapsed = () => `${((Date.now() - started) / 1000).toFixed(1)}s`;
    const step = (next: string) => { stage = next; console.info(`${label} ${provision ? 'setup' : 'start'}: ${next} (${elapsed()})`); };
    console.info(`${label} ${provision ? 'setup' : 'start'}: ${stage}`);
    try{
      const context=await open(computer,provision);
      if(!context)return failed('The original macOS VM profile is unavailable.');
      if (provision) {
        step('reconcile setup');
        const original = await context.custody.current();
        const state = original.state === 'new' ? 'unallocated' : await context.custody.inspectDesktop();
        if (original.state === 'new' || (original.state === 'setup' && state === 'setup-stopped')) {
          step('prepare native VM and enroll guest');
          await context.custody.create(computer.resources);
        } else if (original.state !== 'enrolled' || (state !== 'stopped' && state !== 'running'))
          return failed('The original macOS VM could not confirm it was safe to resume setup.');
      } else if(!await context.ready())return failed('Finish setup for the original macOS VM before restarting it.');
      step('load enrolled guest options');
      const options=await context.custody.options();
      if (provision) {
        step('verify disk capacity');
        await context.custody.ensureDesktopDisk(computer.resources.diskGB);
      }
      step('verify original VM identity');
      if(options.vmId!==`aglit-${computer.id}`)throw Error('Original Desktop VM identity changed');
      step('start guest runtime');
      const runtime=await context.controller.start(options);
      if(runtime.status.state!=='ready'||runtime.status.vmId!==options.vmId)throw Error('Original VM runtime has not started');
      step('save readiness');
      await context.storage.put(namespace,bootstrapKey,options.vmId);
      console.info(`${label} ready after ${elapsed()}`);
      return success(undefined);
    }catch(error){
      console.error(`[Desktop macOS VM] Startup failed: ${stage} after ${elapsed()}: ${describeVmErrorChain(error)}`);
      if (error instanceof CustomerMacStoreEnrollmentProbeError && error.stage === 'no route to the guest over SSH') {
        const retry = provision ? `aglit vm ${computer.id} init` : `aglit vm start ${computer.id}`;
        return failed(`The Mac host could not reach the VM over SSH. On the host, check Aglit in System Settings > Privacy & Security > Local Network and confirm the guest is running before retrying with ${retry}. The original files were preserved.`);
      }
      // The host-installed CLI runtime is the guest's only Aglit owner.
      for(let cause:unknown=error,depth=0;cause instanceof Error&&depth<6;cause=(cause as Error&{cause?:unknown}).cause,depth++)
        if((cause as Error&{guestCommandFailure?:{installStep?:string}}).guestCommandFailure?.installStep==='legacy-desktop')
          return failed(customerGuestAppInstallStepMessage('legacy-desktop')+` Then run aglit vm ${computer.id} init.`);
      const detail=userFacingVmMessage(error);
      return failed(detail?`${detail} The original files were preserved.`
        :`The macOS VM or its guest runtime could not finish starting (${stage}). The original files were preserved.`);
    }
  }

  return {
    hasActiveEngine: hasLiveMacVmEngine,
    async checkAvailability() {
      try {
        input.assertRuntime();
        await admit();
        return success(undefined);
      } catch (error) {
        console.warn(`[Desktop macOS VM] Unavailable: ${describeVmErrorChain(error)}`);
        return unavailable();
      }
    },
    inspect,
    // Quitting Desktop (an update, a restart) saves a running VM's RAM image;
    // a guest shutdown or vm stop leaves none. The saved image is the evidence.
    async interruptedByHost(computer) {
      try {
        const context = await open(computer);
        return context ? await context.custody.inspectDesktop() === 'stopped' && await context.custody.hasSavedRunningState() : false;
      } catch { return false; }
    },
    provision:computer=>connect(computer,true),
    start:computer=>connect(computer,false),
    async diskState(computer) {
      try {
        const context = await open(computer);
        if (!context || !await context.ready()) return;
        const { diskGB, pendingDiskGB } = await context.custody.diskState();
        return { diskGB, pendingDiskGB };
      } catch (error) {
        console.warn(`[Desktop macOS VM] Disk inspection failed: ${describeVmErrorChain(error)}`);
        return undefined;
      }
    },
    async resizeDisk(computer, diskGB, assertCurrent) {
      try {
        const context = await open(computer);
        if (!context || !await context.ready() || await context.custody.inspectDesktop() !== 'running')
          return failed('Start the original Mac VM and finish setup before growing its disk.');
        const { controller, custody } = context;
        const vmId = `aglit-${computer.id}`;
        const disk = await custody.diskState();
        if (diskGB < disk.diskGB) return failed('Shrinking a VM disk is unsupported.');
        if (disk.pendingDiskGB) return failed(`This VM already has a pending ${disk.pendingDiskGB} GB resize.`);
        const ready = () => controller.getStatus().state === 'ready' && controller.getStatus().vmId === vmId;
        if (diskGB > disk.diskGB && (!ready() || !disk.canResize))
          return failed('The running guest is not ready for disk growth. Check the original VM before retrying.');
        await assertCurrent();
        try {
          await custody.ensureDesktopDisk(diskGB, async () => {
            // Read-only activity from the enrolled CLI runtime. A live viewer,
            // provider, transfer, pending approval or unknown status blocks restart.
            const activity = await custody.desktopGuestAccount('update-status').catch(() => null);
            if (!activity || typeof activity.busy !== 'boolean' ||
                ![activity.activeProviderInvocations, activity.activeWebRtcSessions, activity.activeFolderSyncTransfers]
                  .every(count => typeof count === 'number' && Number.isSafeInteger(count) && count >= 0))
              throw new VmUserFacingError('Cannot confirm the original Mac VM is idle. Check its runtime before resizing.');
            if (activity.busy || activity.activeProviderInvocations || activity.activeWebRtcSessions || activity.activeFolderSyncTransfers)
              throw new VmUserFacingError('This VM has active work, a viewer or a pending approval. Retry when it is idle.');
            await assertCurrent();
            if (!ready()) throw Error('The guest connection changed before resizing.');
            // No close intent releases only the vendor viewer. The disk owner
            // needs a live guest for verified shutdown, never a saved RAM image.
            await controller.stop(vmId);
            await assertCurrent();
          });
        } finally {
          // Reattach the original runtime after the cold boots, or after a
          // preflight failure that left the enrolled guest running.
          if (['stopped', 'error'].includes(controller.getStatus().state) && await custody.inspectDesktop() === 'running' &&
              !(await custody.diskState()).pendingDiskGB) {
            await assertCurrent();
            const connected = await connect(computer, false);
            if (!connected.ok) throw Error(connected.reason);
          }
        }
        if (!ready() || await custody.inspectDesktop() !== 'running')
          return failed('Check the disk and running guest with aglit vm status before retrying.');
        return success(undefined);
      } catch (error) {
        console.error(`[Desktop macOS VM] Disk growth failed: ${describeVmErrorChain(error)}`);
        return failed(userFacingVmMessage(error) ?? 'Disk growth or guest reconnection could not be verified. Check aglit vm status before retrying.');
      }
    },
    async initializeGuest(computer) {
      try {
        const context = await open(computer);
        if (!context || await context.custody.inspectDesktop() !== 'running') throw Error('Start the original VM first.');
        const controlsCheckpoint = `aglit-${computer.id}:browser-and-desktop-v1`;
        if (await context.storage.get(namespace, permissionsKey) !== controlsCheckpoint) {
          await context.custody.initializeDesktopGuest();
          await context.storage.put(namespace, permissionsKey, controlsCheckpoint);
        }
        return success(undefined);
      } catch (error) {
        console.error(`[Desktop macOS VM] Guest setup failed: ${describeVmErrorChain(error)}`);
        return failed(userFacingVmMessage(error) ?? 'Guest setup is incomplete. Open the original VM to check for permission prompts, then retry.');
      }
    },
    async guestAccount(computer, action, fields) {
      try {
        const context = await open(computer);
        if (!context || await context.custody.inspectDesktop() !== 'running' || !await context.ready()) throw Error('Start the original VM first.');
        return success(await context.custody.desktopGuestAccount(action, fields));
      } catch (error) {
        console.error(`[Desktop macOS VM] Guest account ${action} failed: ${describeVmErrorChain(error)}`);
        return failed(userFacingVmMessage(error) ?? 'The VM account step did not complete. Check that the VM is running, then retry aglit vm init.');
      }
    },
    async view(computer) {
      try {
        const context = await open(computer);
        if (!context) throw Error('Original VM unavailable');
        await context.custody.openDesktopView();
        return success(undefined);
      } catch { return failed('The original macOS console is unavailable. Start this VM before opening its console.'); }
    },
    async ssh(computer) {
      try {
        const context = await open(computer);
        if (!context) throw Error('Original VM unavailable');
        return success(await context.custody.desktopSsh());
      } catch {
        return failed('Could not verify the original macOS SSH connection. Check the VM with aglit vm status and retry when it is running and reachable.');
      }
    },
    async stop(computer){
      try{
        const context=await open(computer);
        if(!context)return failed('The original macOS VM is unavailable.');
        const activeId = context.controller.getStatus().vmId;
        if (activeId !== undefined) await context.controller.stop(`aglit-${computer.id}`);
        await context.custody.stopVendorGuestExplicitly();
        const state=await context.custody.inspectDesktop();
        return state==='stopped'||state==='setup-stopped'?success(undefined):failed('The macOS VM could not confirm that it stopped.');
      }catch{return failed('The macOS VM did not confirm shutdown.');}
    },
    async delete(computer){
      try{
        const context=await open(computer);
        if(!context||await context.custody.inspectDesktop()!=='stopped')return failed('Stop the original macOS VM before removing it.');
        await context.custody.deleteComputer();
        await context.storage.put(namespace,bootstrapKey,null);
        await context.storage.put(namespace,permissionsKey,null);
        return success(undefined);
      }catch{return failed('The original macOS VM could not be removed safely.');}
    },
  };
}

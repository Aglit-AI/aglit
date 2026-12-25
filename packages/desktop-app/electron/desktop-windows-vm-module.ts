import fs from 'node:fs';
import path from 'node:path';
import { app, BaseWindow, dialog, safeStorage, type BrowserWindow } from 'electron';
import { computerIdPattern, type VmComputer } from '../api/src/services/computers/model';
import { unavailableVm, type VmModule, type VmObservation, type VmResult } from '../api/src/services/computers/vm';
import { isPrivateCustomerProfile } from './customer-host-package';
import { customerCliBootstrapResource } from './customer-cli-bootstrap';
import { customerWindowsHostTransportFile } from './customer-windows-host-transport';
import { openCustomerWindowsOpenVmmAssets } from './customer-windows-openvmm-assets';
import { prepareWindowsProfileAclBinding } from './customer-windows-profile-acl';
import { ensureCustomerWindowsPrivateDirectory } from './customer-windows-private-custody';
import { acquireCustomerWindowsIso, rememberCustomerWindowsIso } from './customer-windows-iso';
import { readCustomerWindowsNativeFacts } from './customer-windows-native';
import { CUSTOMER_WINDOWS_ISO_SHA256 } from './customer-windows-acquisition';
import { CustomerWindowsGuestRuntime } from './customer-windows-guest-runtime';
import { CustomerWindowsOpenVmmCustody, hasLiveOpenVmmEngine, readDesktopWindowsAnswerTemplate } from './customer-windows-openvmm-custody';
import { admitDesktopWindowsVm } from './desktop-windows-vm-runtime';
import { showDesktopWindowsVmConsole } from '../controller-dev/windows-installer-console';
import { describeVmErrorChain, userFacingVmMessage } from './vm-error-chain';

const success = <T>(value: T): VmResult<T> => ({ ok: true, value });
const failed = (reason: string): Extract<VmResult, { ok: false }> => ({ ok: false, code: 'engine-failed', reason });

export function createDesktopWindowsVmModule(input: {
  profile: string;
  assertRuntime(): void;
  getWindow(): BrowserWindow | null;
}): VmModule {
  const root = path.join(input.profile, 'desktop-openvmm-v1');
  type Context = { custody: CustomerWindowsOpenVmmCustody; runtime: CustomerWindowsGuestRuntime };
  const contexts = new Map<string, Context>();
  const stages = new Map<string, string>();
  let admitted: ReturnType<typeof admitDesktopWindowsVm> | undefined;

  function admit() {
    input.assertRuntime();
    return admitted ??= admitDesktopWindowsVm().then(candidate => {
      input.assertRuntime();
      prepareWindowsProfileAclBinding(process.resourcesPath, candidate);
      const resources = openCustomerWindowsOpenVmmAssets(process.resourcesPath, candidate);
      resources.close();
      return candidate;
    }).catch(error => {
      admitted = undefined;
      throw error;
    });
  }

  function present(directory: string) {
    try { fs.lstatSync(directory); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
      throw error;
    }
    if (!isPrivateCustomerProfile(directory)) throw Error('Original private Windows VM profile required');
    return true;
  }

  function window() {
    input.assertRuntime();
    const owner = input.getWindow();
    return owner && !owner.isDestroyed() && owner.isVisible() ? owner : null;
  }

  async function open(computer: VmComputer, create = false): Promise<Context | null> {
    const packaged = await admit();
    if (computer.platform !== 'win32' || !computerIdPattern.test(computer.id)) throw Error('Original Desktop VM record required');
    const profile = path.join(root, computer.id);
    if (create) {
      await ensureCustomerWindowsPrivateDirectory(root);
      await ensureCustomerWindowsPrivateDirectory(profile);
    }
    if (!present(root) || !present(profile)) return null;
    const previous = contexts.get(computer.id);
    if (previous) return previous;
    const original = fs.lstatSync(profile, { bigint: true });
    const assertRuntime = () => {
      input.assertRuntime();
      if (!present(root) || !present(profile)) throw Error('Original Windows VM profile unavailable');
      const current = fs.lstatSync(profile, { bigint: true });
      if (original.ino !== current.ino || original.dev !== current.dev || original.birthtimeNs !== current.birthtimeNs)
        throw Error('Original Windows VM profile changed');
    };
    const custody = new CustomerWindowsOpenVmmCustody({
      profile,
      assertRuntime,
      async assertConsent(_action, vmId) {
        assertRuntime();
        if (vmId !== computer.id) throw Error('Original Windows VM identity changed');
      },
      async selectWindowsImage() {
        const signal = AbortSignal.timeout(60 * 60_000);
        const assertLive = async () => assertRuntime();
        const options = { profile: root, assertRuntime, assertLive, signal };
        let file: string;
        try { file = await acquireCustomerWindowsIso(options); }
        catch (error) {
          if (!(error instanceof Error) || !error.message.startsWith('Microsoft needs confirmation')) throw error;
          const owner = window();
          const picker: Electron.OpenDialogOptions = {
            title: 'Choose the Windows ISO for this virtual machine',
            properties: ['openFile'],
            filters: [{ name: 'Windows installation image', extensions: ['iso'] }],
          };
          stages.set(computer.id, 'waiting for Windows ISO selection on the host');
          const picked = await (owner ? dialog.showOpenDialog(owner, picker) : dialog.showOpenDialog(picker));
          stages.set(computer.id, 'prepare Windows image');
          assertRuntime();
          if (owner?.isDestroyed() || picked.canceled || picked.filePaths.length !== 1) return null;
          file = await rememberCustomerWindowsIso({ ...options, file: picked.filePaths[0] });
        }
        assertRuntime();
        return { path: file, sha256: CUSTOMER_WINDOWS_ISO_SHA256 };
      },
    }, undefined, { package: packaged, catalogId: computer.id });
    const runtime = new CustomerWindowsGuestRuntime({ custody, storage: safeStorage, assertRuntime, desktopVm: packaged });
    const context = { custody, runtime };
    contexts.set(computer.id, context);
    return context;
  }

  async function inspect(computer: VmComputer): Promise<VmResult<VmObservation>> {
    try { await admit(); } catch { return unavailableVm('win32'); }
    try {
      const context = await open(computer);
      if (!context) return success('unallocated');
      const native = await context.custody.inspect();
      if (native.state === 'new') return success('unallocated');
      if (native.vmId !== computer.id || !native.runtime) return success('unresolved');
      const checkpoint = await context.runtime.activationCheckpoint();
      if (checkpoint?.state === 'installed' && await context.runtime.signInConfigured()) return success(native.runtime);
      if (native.runtime === 'running' && computer.state.status === 'setting-up') {
        const owner = await context.runtime.readHostControlOwner('resume-pending-desktop');
        if (owner.guestHardwareId === computer.id) return success('setup-running');
      }
      return success(native.runtime === 'stopped' ? 'setup-stopped' : 'unresolved');
    } catch { return success('unresolved'); }
  }

  // Only read-only checks and the native prompt may race this deadline. Never
  // abandon a disk allocation or let late completion start the next step.
  async function setupCheck(
    name: string, check: (signal: AbortSignal) => Promise<boolean>, owner?: BaseWindow,
  ): Promise<VmResult> {
    const controller = new AbortController();
    const { signal } = controller;
    const cancel = () => controller.abort();
    const interrupted = new Promise<false>(resolve => {
      signal.addEventListener('abort', () => resolve(false), { once: true });
    });
    const timeout = 120_000;
    const deadline = Date.now() + timeout;
    const timer = setTimeout(cancel, timeout);
    app.once('before-quit', cancel);
    owner?.once('close', cancel);
    owner?.once('closed', cancel);
    owner?.once('hide', cancel);
    owner?.once('minimize', cancel);
    try {
      const passed = await Promise.race([check(signal), interrupted]);
      const expired = Date.now() >= deadline;
      const lostOwner = owner && (owner.isDestroyed() || !owner.isVisible() || owner.isMinimized());
      if (passed && !signal.aborted && !expired && !lostOwner) {
        input.assertRuntime();
        return success(undefined);
      }
      const reason = expired ? 'timed out after two minutes' : 'was canceled';
      return { ...failed(name + ' ' + reason + '. Check Desktop on this host before resuming setup.'), resumeSetup: true };
    } finally {
      clearTimeout(timer);
      app.removeListener('before-quit', cancel);
      owner?.removeListener('close', cancel);
      owner?.removeListener('closed', cancel);
      owner?.removeListener('hide', cancel);
      owner?.removeListener('minimize', cancel);
    }
  }

  async function consent(computer: VmComputer): Promise<VmResult> {
    const shell = window();
    const title = 'Set up Windows virtual machine';
    // The headless shell can be a hidden streaming renderer. Give its prompt
    // a taskbar entry without revealing the renderer or creating a web page.
    const owner = shell && !shell.isMinimized() && shell.isEnabled() && shell.isFocusable()
      ? shell : new BaseWindow({
        title, width: 240, height: 80, center: true, show: false, frame: false,
        resizable: false, minimizable: false, maximizable: false, skipTaskbar: false,
      });
    try {
      return await setupCheck('Windows setup confirmation', async signal => {
        const wasOnTop = owner.isAlwaysOnTop();
        try {
          if (!wasOnTop) owner.setAlwaysOnTop(true);
          if (owner !== shell) owner.show();
          owner.moveTop();
          owner.focus();
        } finally {
          if (!wasOnTop && !owner.isDestroyed()) owner.setAlwaysOnTop(false);
        }
        if (signal.aborted || owner.isDestroyed() || !owner.isVisible()) return false;
        if (owner !== shell && !owner.isFocused()) owner.flashFrame(true);
        const decision = await dialog.showMessageBox(owner, {
          signal, type: 'question', title, message: `Set up “${computer.name}”?`,
          detail: 'Review the Microsoft license terms and continue only if you are licensed to install Windows in this virtual machine. Aglit installs Windows and its guest software and enables automatic sign-in inside the virtual machine.',
          buttons: ['Cancel', 'Continue'], defaultId: 0, cancelId: 0, noLink: true,
        });
        return decision.response === 1;
      }, owner);
    } finally {
      if (owner !== shell && !owner.isDestroyed()) owner.destroy();
    }
  }

  async function connect(computer: VmComputer, provision: boolean): Promise<VmResult> {
    const stage = (step: string) => stages.set(computer.id, step);
    stage('admit runtime');
    try {
      const packaged = await admit();
      stage('check host hypervisor');
      const host = await readCustomerWindowsNativeFacts();
      if (!host.client || host.build < 22000 || host.whpState !== 1 || !host.whpUsable || !host.hypervisorPresent)
        return failed('Windows 11 with Windows Hypervisor Platform enabled is required to start this virtual machine.');
      if (!safeStorage.isEncryptionAvailable()) return failed('Windows protected guest storage is unavailable.');
      if (provision) {
        // Check the actual installation resources before allocating native disks.
        stage('check installation resources');
        const checked = await setupCheck('Windows installation resource check', async signal => {
          readDesktopWindowsAnswerTemplate(packaged);
          await customerCliBootstrapResource(packaged);
          if (signal.aborted) return false;
          await customerWindowsHostTransportFile();
          return true;
        });
        if (!checked.ok) return checked;
        stage('waiting for Windows setup confirmation on the host');
        const decision = await consent(computer);
        if (!decision.ok) return decision;
      }
      stage('open profile');
      const context = await open(computer, provision);
      if (!context) return failed('The original Windows VM profile is unavailable.');
      const { custody, runtime } = context;
      const signal = AbortSignal.timeout(90 * 60_000);
      if (provision) {
        stage('prepare Windows image');
        const original = await custody.inspect();
        if (original.state === 'new') {
          if (!await custody.create(computer.resources, signal)) return failed('Choose a verified Windows installation image to continue.');
        } else if (original.vmId !== computer.id || original.runtime !== 'stopped') {
          return failed('The original Windows VM could not confirm that it was safe to resume setup.');
        }
        const state = await runtime.state(), prepared = await custody.hasPreparedInstallation();
        if (state === 'unprepared') {
          if (prepared) return failed('The original Windows installation credentials are unavailable.');
          await runtime.prepare(signal);
        } else if (!prepared) await runtime.resumeUnattendedPreparation(signal);
      }
      // CLI start may resume an enrolled OS with an unfinished guest app.
      // Verify the existing installation without running the installer or
      // claiming that this guest has a host-managed Desktop.
      const resume = !provision && computer.state.status === 'setting-up'
        ? await runtime.readHostControlOwner('resume-pending-desktop') : undefined;
      if (resume && resume.guestHardwareId !== computer.id) return failed('Original Windows guest identity changed.');
      stage('boot VM');
      await custody.open('headless', signal, resume?.installationId);
      stage('wait for guest enrollment');
      await runtime.waitForEnrollment(signal, resume);
      if (resume) {
        if (await custody.readControlState() !== 'running') return failed('The original Windows VM stopped during startup.');
        return success(undefined);
      }
      if (provision) {
        stage('configure sign-in');
        await runtime.configureSignIn(async () => ({ mode: 'automatic' }), signal);
        stage('start first desktop session');
        await runtime.ensureFirstDesktopSession(signal);
        stage('install Aglit');
        const installed = await runtime.installCliApplication(signal);
        if (installed.state !== 'installed') throw Error(`Original guest installation incomplete (state ${String(installed.state)})`);
      }
      stage('read guest readiness');
      const ready = await runtime.readNativeReadiness('status', signal);
      if (ready.state === 'revoked') throw Error('Original Windows guest readiness revoked');
      stage('record activation');
      if (provision) await runtime.recordActivation('installed');
      return success(undefined);
    } catch (error) {
      console.error(`[Desktop Windows VM] Startup failed: ${stages.get(computer.id)}: ${describeVmErrorChain(error)}`);
      const detail = userFacingVmMessage(error);
      return failed(detail
        ? `${detail} The original files were preserved.`
        : `The Windows VM or its guest runtime could not finish starting (${stages.get(computer.id)}). The original files were preserved.`);
    } finally {
      stages.delete(computer.id);
    }
  }

  return {
    hasActiveEngine: hasLiveOpenVmmEngine,
    setupStage: computer => stages.get(computer.id),
    inspect,
    async interruptedByHost(computer) {
      try {
        await admit();
        const context = await open(computer);
        return context ? await context.custody.interruptedWhileRunning() : false;
      } catch { return false; }
    },
    provision: computer => connect(computer, true),
    start: computer => connect(computer, false),
    async initializeGuest(computer) {
      stages.set(computer.id, 'verify guest installation');
      try {
        const context = await open(computer);
        if (!context || await context.custody.readControlState() !== 'running') throw Error('Original running VM required');
        const signal = AbortSignal.timeout(35 * 60_000);
        // Provisioning already runs this exact script. Reuse that checkpoint
        // when the enrolled runtime still answers; otherwise use the original
        // guest startup script to resume the same installation.
        const checkpoint = await context.runtime.activationCheckpoint();
        if (checkpoint?.state !== 'installed' || await context.runtime.cliDesktopNeedsResume(signal)) {
          const result = await context.runtime.installCliApplication(signal);
          if (result.state !== 'installed') throw Error('Original Windows guest setup incomplete');
          if (checkpoint?.state !== 'installed') await context.runtime.recordActivation('installed');
        }
        if ((await context.runtime.readNativeReadiness('status', signal)).state === 'revoked')
          throw Error('Original Windows guest setup incomplete');
        return success(undefined);
      } catch (error) {
        console.error(`[Desktop Windows VM] Guest setup failed: ${describeVmErrorChain(error)}`);
        return failed(userFacingVmMessage(error) ?? 'Windows guest setup is incomplete. Check the original guest and retry.');
      } finally {
        stages.delete(computer.id);
      }
    },
    async view(computer) {
      try {
        const context = await open(computer);
        if (!context) throw Error('Original VM unavailable');
        await showDesktopWindowsVmConsole(await context.custody.desktopConsole());
        return success(undefined);
      } catch (error) {
        return failed(userFacingVmMessage(error) ?? 'The original Windows console is unavailable. Check that this VM is running on this host.');
      }
    },
    async ssh(computer) {
      try {
        const context = await open(computer);
        if (!context) throw Error('Original VM unavailable');
        const owner = await context.runtime.readHostControlOwner();
        if (owner.guestHardwareId !== computer.id) throw Error('Original guest identity changed');
        return success(await context.custody.desktopSsh());
      } catch { return failed('The original Windows SSH connection is unavailable. Start this VM before connecting.'); }
    },
    async stop(computer) {
      try {
        const context = await open(computer);
        if (!context) return failed('The original Windows VM is unavailable.');
        await context.custody.stop();
        const native = await context.custody.inspect();
        if (native.vmId === computer.id && native.runtime === 'stopped') return success(undefined);
      } catch { /* Keep the catalog's running reservation when native shutdown is uncertain. */ }
      return failed('The Windows VM could not confirm shutdown.');
    },
    async delete(computer) {
      try {
        const context = await open(computer);
        const native = await context?.custody.inspect();
        if (!context || native?.vmId !== computer.id || native.runtime !== 'stopped')
          return failed('Stop the original Windows VM before removing it.');
        await context.custody.deleteComputer();
        contexts.delete(computer.id);
        return success(undefined);
      } catch { return failed('The original Windows VM could not be removed safely.'); }
    },
  };
}

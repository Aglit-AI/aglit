import { app, BrowserWindow, dialog, ipcMain, safeStorage, shell } from 'electron';
import { createCustomerWindowsSetup } from './customer-windows-setup';
import { createCustomerWindowsSetupStorage } from './customer-windows-setup-storage';
import { isCustomerHostRuntime } from './customer-host-session';
import { parseCustomerLocalDraft } from './customer-local-setup-storage';

const actions = ['state', 'save', 'detect-accounts', 'prepare-windows', 'install-vm-engine',
  'open-windows-download', 'create-vm', 'open-vm-setup', 'enroll-windows-vm', 'activate-vm', 'stop-vm'] as const;

/** OS-owned Windows setup, exposed only to the app's fixed first-party main frame. */
export function mountCustomerWindowsFirstPartySetup(deps: {
  window(): BrowserWindow | null;
  origin: string;
}) {
  const entry = new URL('/setup/local-employee', deps.origin).href;
  let closed = false;
  let detectedAccounts: Awaited<ReturnType<ReturnType<typeof createCustomerWindowsSetup>['detectAccounts']>> = [];
  const assertRuntime = () => {
    if (closed || process.platform !== 'win32' || !isCustomerHostRuntime()) throw new Error('Installed Windows customer setup required');
  };
  const assertWindow = () => {
    assertRuntime();
    const window = deps.window();
    if (!window || window.isDestroyed() || window.webContents.isDestroyed() || window.webContents.getURL() !== entry)
      throw new Error('Open local setup to continue');
    return window;
  };
  const choices = createCustomerWindowsSetupStorage({ profile: app.getPath('userData'), assertRuntime, protectedStorage: safeStorage });
  const setup = createCustomerWindowsSetup({
    profile: app.getPath('userData'), assertRuntime, protectedStorage: safeStorage,
    assertConsent: async (action, vmId) => {
      if (action === 'open-mini-computer' || action === 'stop-mini-computer') { assertWindow(); return; }
      const descriptions = {
        'install-mini-computer-engine': ['Install the mini computer engine?', 'Download the verified free Oracle VirtualBox base package. Windows guides you through its installer and driver permissions. No Extension Pack is installed.'],
        'prepare-windows': ['Prepare Windows?', 'Open Windows Features so you can enable Windows Hypervisor Platform. Windows may require a restart. Aglit does not restart your computer.'],
        'create-mini-computer': ['Create your mini computer?', 'Create a separate Windows mini computer on this physical computer. Existing virtual machines and personal files are preserved.'],
        'open-mini-computer': ['Open your mini computer?', 'Open the window for your own mini computer.'],
        'stop-mini-computer': ['Shut down your mini computer?', 'Ask this mini computer to shut down normally. Save work inside it first.'],
        'install-windows-in-mini-computer': ['Install Windows inside your mini computer?', 'Windows will be installed only on the new virtual disk. Review the Microsoft Windows license terms for your selected installation image and confirm that you have the required license before continuing. Your physical Windows installation stays unchanged.'],
        'bootstrap-mini-computer': ['Set up apps inside your mini computer?', 'Install the same Aglit app and verified browser inside this mini computer. Browser and computer-access permissions are granted inside it.'],
      } as const;
      const [message, detail] = descriptions[action];
      const result = await dialog.showMessageBox(assertWindow(), { type: 'question', title: 'Set up mini computer',
        message, detail: detail + (vmId ? '\nMini computer: ' + vmId : ''),
        buttons: ['Cancel', 'Continue'], defaultId: 0, cancelId: 0, noLink: true });
      assertWindow();
      if (result.response !== 1) throw new Error('Setup cancelled');
    },
    selectWindowsIso: async () => {
      const result = await dialog.showOpenDialog(assertWindow(), { title: 'Choose the Windows download for your mini computer',
        properties: ['openFile'], filters: [{ name: 'Windows installation image', extensions: ['iso'] }] });
      assertWindow();
      return result.canceled ? null : result.filePaths.length === 1 ? result.filePaths[0] : null;
    },
    launchVendorInstaller: async file => { assertWindow(); const error = await shell.openPath(file); if (error) throw new Error('Windows could not open the verified installer'); },
    openExternal: async url => { assertWindow(); await shell.openExternal(url); },
  });
  ipcMain.handle('customer-first-party-setup', async (event, request: unknown) => {
    const window = assertWindow();
    if (event.sender !== window.webContents || event.senderFrame !== event.sender.mainFrame ||
        event.senderFrame.url !== entry || !request || typeof request !== 'object' || Array.isArray(request))
      throw new Error('Native setup requires its own main frame');
    const fields = request as Record<string, unknown>;
    if (Object.keys(fields).some(key => !['action', 'input'].includes(key)) ||
        !actions.some(action => action === fields.action) || (fields.action !== 'save' && fields.input !== undefined))
      throw new Error('Invalid Windows setup request');
    if (fields.action === 'save') parseCustomerLocalDraft(fields.input);
    if (fields.action === 'state') {
      const state = await setup.getState();
      const draft = await choices.read();
      assertWindow();
      return { ...state, localSetupAvailable: true, detectedAccounts, draft,
        vm: { ...state.vm, runtime: { state: state.vm.configuration?.state === 'bootstrapping' ? 'starting' :
          state.vm.configuration?.state === 'ready' ? 'ready' : 'stopped' } } };
    }
    if (fields.action === 'save') return choices.save(fields.input);
    if (fields.action === 'detect-accounts') { detectedAccounts = await setup.detectAccounts(); assertWindow(); return { success: true }; }
    if (fields.action === 'prepare-windows') return setup.prepareWindows();
    if (fields.action === 'install-vm-engine') return setup.installEngine();
    if (fields.action === 'open-windows-download') return setup.openWindowsDownload();
    if (fields.action === 'create-vm') return setup.createVm();
    if (fields.action === 'open-vm-setup') return setup.openVm();
    if (fields.action === 'enroll-windows-vm') return setup.enrollVm();
    if (fields.action === 'activate-vm') return setup.activateVm();
    if (fields.action === 'stop-vm') return setup.stopVm();
    throw new Error('Windows setup step unavailable');
  });
  const dispose = () => { closed = true; setup.cancel(); ipcMain.removeHandler('customer-first-party-setup'); };
  app.once('will-quit', dispose);
  return { platform: 'windows' as const, dispose };
}

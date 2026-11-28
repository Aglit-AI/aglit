import { app, type BrowserWindow } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { parseComputerSetupInput, type ComputerSetupInput } from '../../host-setup-shared/src/contracts/customer-computer-setup';
import { backgroundDevelopment } from './background';
import { CUSTOMER_HOST_CONSOLE_ORIGIN } from '../../host-setup-shared/src/contracts/customer-host-console';

const flag = '--set-up-computer=';
/** Explicit local development command, never a production or renderer flag. */
export function windowsDevelopmentOperation(argv: readonly string[]): ComputerSetupInput | undefined {
  const selected = argv.filter(argument => argument.startsWith(flag));
  if (!selected.length) return;
  if (selected.length !== 1 || app.isPackaged || process.platform !== 'win32' || !backgroundDevelopment) throw Error('One bounded Windows development setup operation required');
  const encoded = selected[0].slice(flag.length);
  if (!/^[A-Za-z0-9_-]{16,1024}$/.test(encoded)) throw Error('Closed Windows development setup operation required');
  const bytes = Buffer.from(encoded, 'base64url');
  if (bytes.toString('base64url') !== encoded) throw Error('Canonical Windows development setup operation required');
  return parseComputerSetupInput(JSON.parse(bytes.toString('utf8')), 'windows');
}

/** Invoke the real first-party preload/IPC from the exact visible setup page.
 * The command requires explicit versioned license acceptance; it supplies no
 * VM identity, account, host path or native permission override.
 */
export async function runWindowsDevelopmentOperation(window: BrowserWindow, profile: string, entry: string, input: ComputerSetupInput) {
  if (app.isPackaged || !backgroundDevelopment || window.webContents.getURL() !== entry) throw Error('Original bounded development setup required');
  const file = path.join(profile, 'development-operation-' + randomUUID() + '.json');
  const record = (phase: string, details: object = {}) => fs.writeFileSync(file, JSON.stringify({ kind: 'aglit-windows-development-operation-v1', phase, ...details }), { mode: 0o600 });
  record('creating');
  try {
    const state=await window.webContents.executeJavaScript('window.electronAPI.customerSetup.getState()');
    if(state?.vm?.state==='enrolled'){record('existing-enrolled',{vmId:state.vm.vmId});return;}
    const result = await window.webContents.executeJavaScript('window.electronAPI.customerSetup.createVm(' + JSON.stringify(input) + ')');
    record('created', { vmId: result?.vmId });
  } catch (error) {
    record('failed', { reason: error instanceof Error ? error.message.slice(0, 512) : 'Native setup unavailable' });
  }
}

/** Reconnect through the same native preload used by setup's Continue button. */
export async function resumeWindowsDevelopmentComputer(window: BrowserWindow, profile: string, entry: string) {
  if (app.isPackaged || !backgroundDevelopment || window.webContents.getURL() !== entry) throw Error('Bounded native development resume required');
  const file = path.join(profile, 'development-resume-' + randomUUID() + '.json');
  const record = (phase: string, detail?: string) => fs.writeFileSync(file, JSON.stringify({kind:'aglit-windows-development-resume-v1',phase,...(detail?{detail}:{})}), {mode:0o600});
  record('connecting');
  try {
    const state = await window.webContents.executeJavaScript('window.electronAPI.customerSetup.getState()');
    if (state?.vm?.state !== 'enrolled') throw Error('Existing enrolled development computer required');
    record('connecting',JSON.stringify({selectionLocked:state.vm.selectionLocked===true,configured:Boolean(state.vm.configuration?.employeeId),modelAccounts:state.modelAccounts?.length??0,savedModel:typeof state.draft?.model==='string'}));
    // The renderer automatically resumes an enrolled computer. Observe that
    // real continuation rather than racing it with a second activation.
    const at = process.argv.indexOf('--duration-ms');
    const deadline = Date.now() + Math.max(10000, Number(process.argv[at + 1] ?? 60000) - 15000);
    while (!window.isDestroyed() && window.webContents.getURL() !== CUSTOMER_HOST_CONSOLE_ORIGIN + '/') {
      if (Date.now() > deadline) throw Error('Native Desktop did not connect within the bounded run');
      await new Promise(resolve => setTimeout(resolve, 500));
    }
    if (window.isDestroyed()) throw Error('Development Host closed before Desktop connected');
    record('connected');
    if(process.argv.includes('--capture-setup')){
      await new Promise(resolve=>setTimeout(resolve,2000));
      if(!window.isDestroyed()&&window.webContents.getURL()===CUSTOMER_HOST_CONSOLE_ORIGIN+'/')await window.webContents.capturePage().then(image=>fs.writeFileSync(path.join(profile,'development-connected-'+Date.now()+'.png'),image.toPNG(),{flag:'wx',mode:0o600}));
    }
  } catch (error) { record('failed', error instanceof Error ? error.message.slice(0,512) : 'Native resume unavailable'); }
}

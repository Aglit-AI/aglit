import { app, type BrowserWindow } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { parseComputerSetupInput, type ComputerSetupInput } from '../../host-setup-shared/src/contracts/customer-computer-setup';
import { backgroundDevelopment } from './background';

const flag = '--set-up-computer=';
/** Explicit local development command, never a production or renderer flag. */
export function windowsDevelopmentOperation(argv: readonly string[]): ComputerSetupInput | undefined {
  const selected = argv.filter(argument => argument.startsWith(flag));
  if (!selected.length) return;
  if (selected.length !== 1 || app.isPackaged || process.platform !== 'win32' || !backgroundDevelopment) throw Error('One background Windows development setup operation required');
  const encoded = selected[0].slice(flag.length);
  if (!/^[A-Za-z0-9_-]{16,1024}$/.test(encoded)) throw Error('Closed Windows development setup operation required');
  const bytes = Buffer.from(encoded, 'base64url');
  if (bytes.toString('base64url') !== encoded) throw Error('Canonical Windows development setup operation required');
  return parseComputerSetupInput(JSON.parse(bytes.toString('utf8')), 'windows');
}

/** Invoke the real first-party preload/IPC from the exact hidden setup page.
 * The command requires explicit versioned license acceptance; it supplies no
 * VM identity, account, host path or native permission override.
 */
export async function runWindowsDevelopmentOperation(window: BrowserWindow, profile: string, entry: string, input: ComputerSetupInput) {
  if (app.isPackaged || !backgroundDevelopment || (window.isVisible() && !process.argv.includes('--show-host')) || window.webContents.getURL() !== entry) throw Error('Original bounded development setup required');
  const file = path.join(profile, 'development-operation-' + randomUUID() + '.json');
  const record = (phase: string, details: object = {}) => fs.writeFileSync(file, JSON.stringify({ kind: 'aglit-windows-development-operation-v1', phase, ...details }), { mode: 0o600 });
  record('creating');
  try {
    const state=await window.webContents.executeJavaScript('window.electronAPI.customerSetup.getState()');
    if(state?.vm?.state==='enrolled'){await window.webContents.executeJavaScript('window.electronAPI.customerSetup.openVmSetup()');record('existing-enrolled',{vmId:state.vm.vmId});return;}
    const result = await window.webContents.executeJavaScript('window.electronAPI.customerSetup.createVm(' + JSON.stringify(input) + ')');
    record('created', { vmId: result?.vmId });
  } catch (error) {
    record('failed', { reason: error instanceof Error ? error.message.slice(0, 512) : 'Native setup unavailable' });
  }
}

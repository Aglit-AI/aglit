import os from 'node:os';
import path from 'node:path';
import { safeStorage } from 'electron';
import { createCustomerWindowsGuestModelWorker as createWorker } from './customer-windows-guest-models';
import { resolveCodexNativeCommand } from '../api/src/services/provider/codex-native-command';
import { readCustomerFleetPublicKeys } from './customer-fleet-public-keys';
import type { CustomerGuestWorkerComposition } from './customer-guest-service-contract';

export function createCustomerWindowsGuestModelWorker(composition: CustomerGuestWorkerComposition) {
  if (process.platform !== 'win32' || !path.win32.isAbsolute(process.resourcesPath ?? '') || !path.win32.isAbsolute(composition.geminiWorkerPath)) throw new Error('Actual native Windows guest resources required');
  const nodePath = path.win32.join(process.resourcesPath, 'app.asar.unpacked', 'dist-electron', 'runtime', 'node.exe');
  const command = resolveCodexNativeCommand(nodePath, [path.win32.join(process.resourcesPath, 'app.asar.unpacked', 'node_modules', '@openai', 'codex', 'bin', 'codex.js')], process.env);
  if (command.command === nodePath || command.args.length) throw new Error('Reviewed native Windows guest Codex unavailable');
  return createWorker({ ...composition, profile: path.win32.join(os.homedir(), 'AppData', 'Local', 'Aglit Customer Guest', 'profile'), storage: safeStorage,
    nodePath, codexCliPath: command.command, geminiWorkerPath: composition.geminiWorkerPath, fleetPublicKeys: readCustomerFleetPublicKeys() });
}

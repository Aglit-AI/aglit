import os from 'node:os';
import path from 'node:path';
import { createCustomerMacGuestModelWorker as createWorker } from './customer-mac-guest-models';
import { resolveCodexNativeCommand } from '../api/src/services/provider/codex-native-command';
import { readCustomerFleetPublicKeys } from './customer-fleet-public-keys';
import type { CustomerGuestWorkerComposition } from './customer-guest-service-contract';

/** Separately bundled verified generation; never imported by the native broker. */
export function createCustomerMacGuestModelWorker(composition: CustomerGuestWorkerComposition) {
  if (process.platform !== 'darwin' || !path.isAbsolute(process.resourcesPath ?? '') || !path.isAbsolute(composition.geminiWorkerPath)) throw new Error('Actual native guest resources required');
  const nodePath = path.join(process.resourcesPath, 'app.asar.unpacked/dist-electron/runtime/node');
  const command = resolveCodexNativeCommand(nodePath, [path.join(process.resourcesPath, 'app.asar.unpacked/node_modules/@openai/codex/bin/codex.js')], process.env);
  if (command.command === nodePath || command.args.length) throw new Error('Reviewed native guest Codex unavailable');
  return createWorker({ ...composition, profile: path.join(os.homedir(), 'Library/Application Support/Aglit Customer Guest/profile'),
    nodePath, codexCliPath: command.command, geminiWorkerPath: composition.geminiWorkerPath, fleetPublicKeys: readCustomerFleetPublicKeys() });
}

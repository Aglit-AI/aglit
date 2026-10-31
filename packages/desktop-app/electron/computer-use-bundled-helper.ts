import fs from 'node:fs';
import path from 'node:path';

/** The signed macOS release owns this resource; never borrow another app's helper. */
export function configureBundledComputerUseHelper(resources: string): string | undefined {
  if (process.platform !== 'darwin') return undefined;
  const helper = path.join(resources, 'codex-computer-use', 'Codex Computer Use.app');
  if (!fs.existsSync(helper) || fs.realpathSync(helper) !== helper || !fs.statSync(helper).isDirectory())
    throw new Error('Bundled Codex Computer Use helper is unavailable. Reinstall the signed Aglit runtime.');
  process.env.SKY_CUA_SERVICE_PATH = helper;
  return helper;
}

import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import type { CustomerCodexCommand } from './customer-codex-login';

/** A fixed official native CLI is used for login/status only, never inference. */
export async function resolveCustomerCodexLoginCommand(home: string, assertOwner: () => Promise<unknown>, signal: AbortSignal): Promise<CustomerCodexCommand> {
  const verify = async (target: string, identifier: string) => {
    await assertOwner();
    if (signal.aborted) throw new Error('Codex sign-in cancelled');
    await new Promise<void>((resolve, reject) => {
      execFile('/usr/bin/codesign', ['--verify', '--deep', '--strict', '-R',
        '=identifier "' + identifier + '" and anchor apple generic and certificate leaf[subject.OU] = "2DC432GLL2"', target],
      { timeout: 30000, maxBuffer: 4096, signal }, error => error ? reject(new Error('Official Codex app verification failed')) : resolve());
    });
    await assertOwner();
  };
  if (process.platform !== 'darwin' || !path.isAbsolute(home) || fs.realpathSync(home) !== home)
    throw new Error('Official Codex app required for sign-in');
  for (const directory of ['/Applications', path.join(home, 'Applications')]) {
    for (const name of ['ChatGPT.app', 'Codex.app']) {
      const bundle = path.join(directory, name);
      try {
        const stat = fs.lstatSync(bundle);
        if (!stat.isDirectory() || stat.isSymbolicLink() || (stat.mode & 0o022) ||
            ![0, process.getuid?.()].includes(stat.uid) || fs.realpathSync(bundle) !== bundle) continue;
        await verify(bundle, 'com.openai.codex');
        // Current app bundle layout and the earlier official native CLI layout.
        for (const relative of ['codex-cli/CodexCLI.app/Contents/MacOS/codex', 'codex']) {
          const executable = path.join(bundle, 'Contents/Resources', relative);
          try {
            const file = fs.lstatSync(executable);
            if (!file.isFile() || file.isSymbolicLink() || !(file.mode & 0o111) ||
                (file.mode & 0o022) || fs.realpathSync(executable) !== executable) continue;
            await verify(executable, 'codex');
            return { command: executable, args: [] };
          } catch { if (signal.aborted) throw new Error('Codex sign-in cancelled'); }
        }
      } catch { if (signal.aborted) throw new Error('Codex sign-in cancelled'); }
    }
  }
  throw new Error('Install the official Codex app in Applications before signing in');
}

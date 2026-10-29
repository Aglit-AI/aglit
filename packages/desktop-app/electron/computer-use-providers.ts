import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import { PathManager } from '../api/src/utils/path-manager';

const execute = promisify(execFile);
export type ComputerUseProvider = 'codex' | 'claude';

/** Ask the bundled provider itself about the original user's login. No recursive
 * home/cache scans, credential output, proxy credentials or account transfer. A
 * successful status is login evidence, not proof of a completed inference. */
export async function detectComputerUseProviders() {
  const homes = PathManager.getProviderHomes();
  const results: { provider: ComputerUseProvider; authenticated: boolean }[] = [];
  for (const provider of ['codex', 'claude'] as const) {
    let authenticated = false;
    try {
      const binary = provider === 'codex' ? PathManager.getCodexCliPath() : PathManager.getClaudeCliPath();
      const script = /\.(?:c?js|mjs)$/i.test(binary);
      const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1',
        ...(provider === 'codex' ? { CODEX_HOME: homes.codex.configDir } : { CLAUDE_CONFIG_DIR: homes.claude.configDir }) };
      const { stdout, stderr } = await execute(script ? PathManager.getNodeExecutablePath() : binary,
        [...(script ? [binary] : []), ...(provider === 'codex' ? ['login', 'status'] : ['auth', 'status'])],
        { env, cwd: path.dirname(binary), timeout: 8000, maxBuffer: 16384, windowsHide: true });
      if (provider === 'codex') authenticated = /logged in/i.test(stdout + stderr);
      else {
        try { authenticated = JSON.parse(stdout).loggedIn === true; } catch { authenticated = false; }
      }
    } catch { /* Missing CLI, expired login, denial and timeout are unavailable. */ }
    results.push({ provider, authenticated });
  }
  return results;
}

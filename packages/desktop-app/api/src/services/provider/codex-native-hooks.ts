import fs from 'fs';
import { CODEX_LIFECYCLE_HOOK_FILENAME, codexLifecycleDirectory } from './codex-native-lifecycle-hooks';
import path from 'path';
import { PathManager } from '../../utils/path-manager';
import { CODEX_NATIVE_SEARCH_HOOK_FILENAME } from './adapters/codex-native-search';
import { createCodexPendingMcpGuard, type CodexPendingMcpGuard } from './codex-pending-mcp-guard';

export interface CodexNativeGuard {
  manifestPath: string;
  command: string;
  matcher: string;
  stopGuard?: CodexPendingMcpGuard;
  lifecycleCommand: string;
  lifecycleDirectory: string;
}

export function createCodexNativeGuard(
  env: NodeJS.ProcessEnv,
  nodeExecutable: string
): CodexNativeGuard {
  const home = env.CODEX_HOME;
  if (!home) throw new Error('Codex command guard requires a session-scoped home');
  const search = env.AGLIT_CODEX_NATIVE_SEARCH_ENABLED === '1' && env.AGLIT_CODEX_NATIVE_IO_ENABLED !== '1';
  const script = search
    ? path.join(env.CODEX_HOME_DIR || home, 'hooks', CODEX_NATIVE_SEARCH_HOOK_FILENAME)
    : path.join(home, 'mcp-only-guard.cjs');
  if (!fs.existsSync(script)) throw new Error('Codex command guard script is missing');
  return {
    manifestPath: path.join(home, 'hooks.json'),
    command:
      '"' +
      PathManager.getShortPath(nodeExecutable) +
      '" "' +
      PathManager.getShortPath(script) +
      '"',
    matcher: search ? '^Bash$' : '.*',
    stopGuard: createCodexPendingMcpGuard(home, nodeExecutable),
    lifecycleDirectory: codexLifecycleDirectory(env),
    lifecycleCommand: '"' + PathManager.getShortPath(nodeExecutable) + '" "' +
      PathManager.getShortPath(path.join(home, CODEX_LIFECYCLE_HOOK_FILENAME)) + '"',
  };
}

export function codexNativeGuardManifest(guard: CodexNativeGuard): string {
  return (
    JSON.stringify(
      {
        hooks: {
          PreToolUse: [
            {
              matcher: guard.matcher,
              hooks: [{ type: 'command', command: guard.command, timeout: 5 }],
            },
            {
              matcher: '.*',
              hooks: [{ type: 'command', command: guard.lifecycleCommand, timeout: 2147483 }],
            },
          ],
          PostToolUse: [{ matcher: '.*', hooks: [{ type: 'command', command: guard.lifecycleCommand, timeout: 5 }] }],
        },
      },
      null,
      2
    ) + '\n'
  );
}

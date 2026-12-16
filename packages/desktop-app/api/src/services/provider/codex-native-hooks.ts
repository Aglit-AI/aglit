import fs from 'fs';
import { CODEX_LIFECYCLE_HOOK_FILENAME, codexLifecycleDirectory } from './codex-native-lifecycle-hooks';
import path from 'path';
import { PathManager } from '../../utils/path-manager';
import { CODEX_NATIVE_READ_HOOK_FILENAME } from './adapters/codex-native-read';
import { createCodexPendingMcpGuard, type CodexPendingMcpGuard } from './codex-pending-mcp-guard';

export interface CodexNativeGuard {
  manifestPath: string;
  command: string;
  /** Read-only native mode: validates each native shell command. */
  readCommand?: string;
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
  const read = env.AGLIT_CODEX_NATIVE_READ_ENABLED === '1' && env.AGLIT_CODEX_NATIVE_IO_ENABLED !== '1';
  const script = path.join(home, 'mcp-only-guard.cjs');
  const readScript = path.join(env.CODEX_HOME_DIR || home, 'hooks', CODEX_NATIVE_READ_HOOK_FILENAME);
  if (!fs.existsSync(script) || (read && !fs.existsSync(readScript)))
    throw new Error('Codex command guard script is missing');
  // Shorten the shared directory once. Each per-file conversion otherwise starts
  // cmd.exe synchronously, and these fixed filenames contain no spaces.
  const nodePath = PathManager.getShortPath(nodeExecutable);
  const hookHome = PathManager.getShortPath(home);
  const node = (file: string) => '"' + nodePath + '" "' + file + '"';
  return {
    manifestPath: path.join(home, 'hooks.json'),
    command: node(path.join(hookHome, path.basename(script))),
    ...(read ? { readCommand: node(PathManager.getShortPath(readScript)) } : {}),
    stopGuard: createCodexPendingMcpGuard(home, nodePath, hookHome),
    lifecycleDirectory: codexLifecycleDirectory(env),
    lifecycleCommand: node(path.join(hookHome, CODEX_LIFECYCLE_HOOK_FILENAME)),
  };
}

export function codexNativeGuardManifest(guard: CodexNativeGuard): string {
  return (
    JSON.stringify(
      {
        hooks: {
          PreToolUse: [
            {
              matcher: '.*',
              hooks: [{ type: 'command', command: guard.command, timeout: 5 }],
            },
            ...(guard.readCommand ? [{
              matcher: '^(Bash|exec_command)$',
              hooks: [{ type: 'command', command: guard.readCommand, timeout: 5 }],
            }] : []),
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

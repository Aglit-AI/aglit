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
  /** Tool-name matcher for the guard and lifecycle hooks. Absent means every tool. */
  toolMatcher?: string;
}

const HOOK_NAME_ALPHABET = [...'.0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ_abcdefghijklmnopqrstuvwxyz'];
const HOOK_NAME_ANY = '[.0-9A-Z_a-z]';
function hookNameClass(characters: string[]): string {
  let text = '';
  for (let index = 0; index < characters.length; index++) {
    let last = index;
    while (last + 1 < characters.length &&
        characters[last + 1].charCodeAt(0) === characters[last].charCodeAt(0) + 1) last++;
    text += last - index >= 2 ? characters[index] + '-' + characters[last] : characters.slice(index, last + 1).join('');
    index = last;
  }
  return '[' + text + ']';
}

/**
 * A matcher for every tool name except the given ones. Codex starts a shell and a
 * Node process per hook, about 1.5 s each on Windows, and both the guard and the
 * lifecycle hook return at once for the runtime's own registered tools, so those
 * calls skip the launches. Codex's matcher is a Rust regex with no lookahead, so
 * the exclusion is spelled out as a prefix tree. Any name that differs from a
 * listed one by a single character still matches. Returns undefined, meaning
 * every tool, when a name cannot be expressed exactly.
 */
export function codexToolMatcherExcluding(names: readonly string[]): string | undefined {
  const unique = [...new Set(names)];
  if (!unique.length || unique.length > 512 || unique.some(name => !/^[A-Za-z0-9_.]{1,100}$/.test(name))) return undefined;
  type Node = { end: boolean; next: Map<string, Node> };
  const tree: Node = { end: false, next: new Map() };
  for (const name of unique) {
    let node = tree;
    for (const character of name) {
      let child = node.next.get(character);
      if (!child) { child = { end: false, next: new Map() }; node.next.set(character, child); }
      node = child;
    }
    node.end = true;
  }
  const render = (node: Node): string => {
    const parts: string[] = [];
    const other = HOOK_NAME_ALPHABET.filter(character => !node.next.has(character));
    if (other.length) parts.push(hookNameClass(other) + HOOK_NAME_ANY + '*');
    for (const [character, child] of node.next) parts.push((character === '.' ? '\\.' : character) + render(child));
    const body = '(?:' + parts.join('|') + ')';
    // A listed name must continue to differ; any other prefix may also stop here.
    return node.end ? body : body + '?';
  };
  const pattern = '[^.0-9A-Z_a-z]|^' + render(tree) + '$';
  return pattern.length <= 200_000 ? pattern : undefined;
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
  // Hook commands already quote each path. Keep that spelling stable across
  // preparation, launch and resume. A short-name lookup can time out and
  // otherwise change the guard manifest between two equivalent launches.
  // Retain Windows alias handling for paths containing shell metacharacters.
  const hookPath = (value: string) =>
    process.platform === 'win32' && /[%!^&|<>()]/.test(value) ? PathManager.getShortPath(value) : value;
  const nodePath = hookPath(nodeExecutable);
  const hookHome = hookPath(home);
  const node = (file: string) => '"' + nodePath + '" "' + file + '"';
  return {
    manifestPath: path.join(home, 'hooks.json'),
    command: node(path.join(hookHome, path.basename(script))),
    ...(read ? { readCommand: node(hookPath(readScript)) } : {}),
    stopGuard: createCodexPendingMcpGuard(home, nodePath, hookHome),
    lifecycleDirectory: codexLifecycleDirectory(env),
    lifecycleCommand: node(path.join(hookHome, CODEX_LIFECYCLE_HOOK_FILENAME)),
  };
}

export function codexNativeGuardManifest(guard: CodexNativeGuard): string {
  const matcher = guard.toolMatcher ?? '.*';
  return (
    JSON.stringify(
      {
        hooks: {
          PreToolUse: [
            {
              matcher,
              hooks: [{ type: 'command', command: guard.command, timeout: 5 }],
            },
            ...(guard.readCommand ? [{
              matcher: '^(Bash|exec_command)$',
              hooks: [{ type: 'command', command: guard.readCommand, timeout: 5 }],
            }] : []),
            {
              matcher,
              hooks: [{ type: 'command', command: guard.lifecycleCommand, timeout: 2147483 }],
            },
          ],
          PostToolUse: [{ matcher, hooks: [{ type: 'command', command: guard.lifecycleCommand, timeout: 5 }] }],
        },
      },
      null,
      2
    ) + '\n'
  );
}

import { Bash, InMemoryFs, MountableFs } from 'just-bash/browser';
import { MobileWorkspace, resolveWorkspacePath, type ComputerWorkspace, type WorkspaceSnapshot } from './workspace';
import { MOBILE_PROJECT_DRIVE } from './mobileProjectDrive';
import { TerminalWorkspaceFs } from './terminalWorkspaceFs';

export const TERMINAL_HELP = `Aglit mobile shell · just-bash
Use Bash commands, pipes, redirection and small scripts in /home/mobile or /tmp.
Files are shared with the editor. Try: echo "Hello" > Documents/hello.txt
codex exec "request" uses your selected AI account.
ssh DEVICE_ID --command "command" runs native SSH on a paired personal Mac.
open <https-url> opens the browser. Native binaries and package installation are unavailable.`;

/** Deliberately small shell grammar. Never evaluate user or model text as JavaScript. */
export function tokenizeCommand(command: string): string[] {
  if (!command.trim() || command.length > 16000 || command.includes('\0')) throw new Error('Enter a command (maximum 16000 characters)');
  const tokens: string[] = [];
  let current = '', quote = '', escaped = false, started = false;
  for (const character of command) {
    if (escaped) { current += character; escaped = false; started = true; continue; }
    if (character === '\\' && quote !== "'") { escaped = true; started = true; continue; }
    if (quote) {
      if (character === quote) quote = '';
      else current += character;
      continue;
    }
    if (character === '"' || character === "'") { quote = character; started = true; continue; }
    if (/[|;&`$<>\n\r]/.test(character)) {
      if (character !== '>') throw new Error('Quote literal text; shell operators and substitutions are unavailable');
      if (started) { tokens.push(current); current = ''; started = false; }
      tokens.push('\0>'); continue;
    }
    if (/\s/.test(character)) {
      if (started) { tokens.push(current); current = ''; started = false; }
    } else { current += character; started = true; }
  }
  if (quote || escaped) throw new Error('Unclosed quote or escape');
  if (started) tokens.push(current);
  return tokens;
}

const writable = (path: string) => path.startsWith('/home/mobile/') || path.startsWith('/tmp/');

export class MobileTerminal {
  cwd = '/home/mobile';
  constructor(private readonly workspace: MobileWorkspace, private readonly open: (url: string) => Promise<string>,
    private driveWorkspace?: ComputerWorkspace, private readonly driveChanged: () => void = () => {}) {}

  setProjectDrive(workspace?: ComputerWorkspace) { this.driveWorkspace = workspace; }

  async execute(command: string, signal?: AbortSignal): Promise<string> {
    if (!command.trim() || command.length > 16000 || command.includes('\0')) throw new Error('Enter a command (maximum 16000 characters)');
    if (command.trim() === 'help') return TERMINAL_HELP;
    if (command.trim() === 'clear') return '';
    if (/^open\s/.test(command.trim())) {
      const args = tokenizeCommand(command);
      if (args.length !== 2) throw new Error('Use open <https-url>');
      return this.open(args[1]);
    }
    const outcome = await this.workspace.transaction(async nodes => {
      if (signal?.aborted) throw new Error('Stopped');
      const base = new InMemoryFs({}, { maxTotalBytes: 4 * 1024 * 1024 });
      for (const [path, node] of Object.entries(nodes).sort(([a], [b]) => a.length - b.length)) {
        if (node.kind === 'directory') base.mkdirSync(path, { recursive: true });
        else base.writeFileSync(path, node.content);
      }
      const fs = new MountableFs({base});
      if (this.driveWorkspace) {
        const mount = new TerminalWorkspaceFs(this.driveWorkspace, MOBILE_PROJECT_DRIVE, signal, this.driveChanged);
        fs.mount(MOBILE_PROJECT_DRIVE, mount);
        fs.mount('/synced-folders', mount);
        const move = fs.mv.bind(fs);
        fs.mv = async (source, target) => {
          const mounted = (value: string) => {
            const path = resolveWorkspacePath(value, '/');
            return path === MOBILE_PROJECT_DRIVE || path.startsWith(MOBILE_PROJECT_DRIVE + '/') || path === '/synced-folders' || path.startsWith('/synced-folders/');
          };
          // A cross-mount move could remove native bytes before the virtual
          // snapshot commits. Copying preserves the original on either side.
          if (mounted(source) !== mounted(target)) throw Error('Copy files into or out of the shared drive instead of moving them');
          await move(source,target);
        };
      }
      const cwd = await fs.exists(this.cwd) && (await fs.stat(this.cwd)).isDirectory ? this.cwd : '/home/mobile';
      const bash = new Bash({ fs, cwd,
        env: { HOME: '/home/mobile', USER: 'mobile' },
        commands: ['bash', 'sh', 'pwd', 'ls', 'cat', 'mkdir', 'touch', 'rm', 'cp', 'mv', 'echo', 'printf', 'head', 'tail', 'wc', 'sort', 'uniq', 'cut', 'tr', 'grep', 'find', 'sed', 'awk', 'jq', 'basename', 'dirname', 'date', 'true', 'false', 'seq', 'tee'],
        defenseInDepth: { enabled: 'auto' },
        executionLimitProfile: 'hardened',
        executionLimits: { maxSourceBytes: 16000, maxCommandCount: 500, maxLoopIterations: 1000,
          maxWorkUnits: 10000, maxTraversalEntries: 1000, maxFileSystemBytes: (this.driveWorkspace ? 64 : 4) * 1024 * 1024,
          maxExecutionTimeMs: this.driveWorkspace ? 30000 : 5000, maxOutputSize: 32768, maxStringLength: 262144, maxArrayElements: 1000 },
      });
      const snapshot = async () => {
        const result = new Map<string, {kind:'directory'} | {kind:'file';bytes:Uint8Array}>();
        for (const path of base.getAllPaths()) {
          const stat = await base.lstat(path);
          if (stat.isSymbolicLink) throw new Error('Symbolic links are unavailable in this workspace');
          result.set(path, stat.isDirectory ? {kind:'directory'} : {kind:'file',bytes:(await base.readFileBuffer(path)).slice()});
        }
        return result;
      };
      const sameBytes = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((value,index) => value === b[index]);
      // The library owns binary pseudo-files such as /proc/self/cmdline. Compare
      // those bytes for integrity; only user workspace files become persisted text.
      const before = await snapshot();
      const result = await bash.exec(command, { signal });
      if (signal?.aborted) throw new Error('Stopped');
      const after = await snapshot();
      for (const path of new Set([...before.keys(), ...after.keys()])) {
        if (writable(path)) continue;
        const a = before.get(path), b = after.get(path);
        if (a?.kind !== b?.kind || a?.kind === 'file' && (b?.kind !== 'file' || !sameBytes(a.bytes,b.bytes)))
          throw new Error('Write inside /home/mobile or /tmp');
      }
      const next: WorkspaceSnapshot = Object.fromEntries(Object.entries(nodes).filter(([path]) => !writable(path)));
      const codec = new InMemoryFs({}, {maxTotalBytes:4*1024*1024});
      for (const [path, node] of after) if (writable(path)) {
        if (node.kind === 'directory') { next[path] = {kind:'directory'}; continue; }
        let text = await base.readFile(path,'utf8');
        // Some UTF-8 decoders consume a BOM. Retain it before the exact round trip.
        if (node.bytes[0] === 0xef && node.bytes[1] === 0xbb && node.bytes[2] === 0xbf && text.charCodeAt(0) !== 0xfeff) text = '\ufeff' + text;
        await codec.writeFile('/value',text);
        if (text.includes('\0') || !sameBytes(node.bytes,await codec.readFileBuffer('/value')))
          throw Error('Keep binary files in the shared drive');
        next[path] = {kind:'file',content:text};
      }
      return { nodes: next, result: { cwd: bash.getCwd(), text: (result.stdout + result.stderr).slice(0, 32768), exitCode: result.exitCode } };
    });
    this.cwd = outcome.cwd;
    if (outcome.exitCode !== 0) throw new Error(outcome.text || `Command exited with status ${outcome.exitCode}`);
    return outcome.text;
  }
}

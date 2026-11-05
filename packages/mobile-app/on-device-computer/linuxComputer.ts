import { NativeModules } from 'react-native';
import { randomUUID } from 'expo-crypto';
import { resolveWorkspacePath, type ComputerWorkspace, type WorkspaceEntry, type WorkspaceSnapshot } from './workspace';
import { tokenizeCommand } from './terminal';
import { linuxPreviewDiagnostic } from './linuxPreviewDiagnostics';

const native = NativeModules.MobileLinuxModule as undefined | {
  available: boolean; containerEngineVersion?: number;
  deleteComputerAssets?(namespace: string, computer: string): Promise<void>;
  open(namespace: string, computer: string): Promise<{ handle: string; origin: string }>;
  waitForPreview(handle: string): Promise<void>;
  exchange(handle: string, message: string): Promise<string>;
};

/** This closure is created only after the native account registry issued its
 * storage binding. No runtime HTTP request or browser message can construct it. */
export class LinuxComputer {
  static get supportsMultipleComputers() { return !native?.available || native.containerEngineVersion === 2; }
  static async delete(namespace: string, computer: string) {
    if (!native?.available) { await native?.deleteComputerAssets?.(namespace, computer); return; }
    if (native.containerEngineVersion !== 2) throw new Error('Update the native Linux engine before deleting this computer');
    const guest = await native.open(namespace, computer);
    const id = randomUUID();
    const response = JSON.parse(await native.exchange(guest.handle, JSON.stringify({ version: 1, id, action: 'delete' })));
    if (response.version !== 1 || response.id !== id || response.result?.deleted !== true) throw new Error(response.error || 'Linux container deletion did not finish');
    await native.deleteComputerAssets?.(namespace, computer);
  }
  private constructor(readonly handle: string, readonly origin: string, private readonly changed: () => void, private readonly output: (text: string) => void) {}
  static async open(namespace: string | undefined, computer: string, changed: () => void, output: (text: string) => void) {
    if (!native?.available || !namespace) return null;
    const guest = await native.open(namespace, computer);
    linuxPreviewDiagnostic('guest-handle-opened');
    if (!guest.handle || !/^http:\/\/127\.0\.0\.1:\d+$/.test(guest.origin)) throw new Error('Invalid native Linux capability');
    return new LinuxComputer(guest.handle, guest.origin, changed, output);
  }
  private preparation: Promise<void> = Promise.resolve();
  ready() { return this.preparation; }
  async previewReady() {
    await this.preparation;
    await native!.waitForPreview(this.handle);
  }

  prepare(snapshot: WorkspaceSnapshot, imported: () => Promise<boolean>, commit: () => Promise<void>) {
    this.preparation = (async () => {
      // The first request waits for this same app's guest agent to boot.
      await this.rawRequest('list', { path: '/home/mobile' });
      linuxPreviewDiagnostic('guest-control-ready');
      if (await imported()) return;
      for (const [path, node] of Object.entries(snapshot).sort(([a], [b]) => a.length - b.length)) {
        if (!(path.startsWith('/home/mobile/') || path.startsWith('/tmp/'))) continue;
        try { await this.rawRequest(node.kind === 'directory' ? 'list' : 'read', { path }); }
        catch (error) {
          if (!/No such file or directory/.test((error as Error).message)) throw error;
          await this.rawRequest(node.kind === 'directory' ? 'mkdir' : 'write', { path, ...(node.kind === 'file' ? { content: node.content } : {}) });
        }
      }
      // Preserve the old JSON workspace for recovery. Existing guest files are
      // never overwritten during an interrupted/resumed one-time import.
      await commit();
    })();
    void this.preparation.catch(error => { linuxPreviewDiagnostic('guest-preparation-failed'); this.output('Linux could not start: ' + error.message + '\n'); });
  }
  private async request(action: string, input: Record<string, string> = {}) {
    await this.preparation;
    return this.rawRequest(action, input);
  }
  private async rawRequest(action: string, input: Record<string, string> = {}): Promise<Record<string, unknown>> {
    const id = randomUUID();
    const response = JSON.parse(await native!.exchange(this.handle, JSON.stringify({ version: 1, id, action, ...input })));
    if (response.version !== 1 || response.id !== id) throw new Error('Foreign Linux response');
    if (typeof response.error === 'string') throw new Error(response.error);
    if (!response.result || typeof response.result !== 'object' || Array.isArray(response.result)) throw new Error('Invalid Linux response');
    return response.result;
  }
  readonly workspace: ComputerWorkspace = {
    list: async path => {
      const result = await this.request('list', { path: resolveWorkspacePath(path) });
      if (!Array.isArray(result.entries) || result.entries.length > 1000) throw new Error('Invalid Linux file listing');
      return result.entries.map((entry: WorkspaceEntry) => {
        if (!entry || typeof entry.name !== 'string' || typeof entry.path !== 'string' || !['file', 'directory'].includes(entry.kind)) throw new Error('Invalid Linux file entry');
        return entry;
      });
    },
    read: async path => {
      const resolved = resolveWorkspacePath(path), result = await this.request('read', { path: resolved });
      if (typeof result.text !== 'string' || result.text.length > 262144) throw new Error('Invalid Linux file response');
      this.remember(resolved, result.text); return result.text;
    },
    write: async (path, content, expected) => {
      const resolved = resolveWorkspacePath(path);
      await this.request('write', { path: resolved, content, ...(expected !== undefined ? { expected_content: expected } : {}) });
      this.remember(resolved, content); this.changed();
    },
    edit: async (path, oldText, newText) => {
      if (!oldText) throw new Error('The text to replace must not be empty');
      const prior = await this.workspace.read(path), index = prior.indexOf(oldText);
      if (index < 0 || prior.indexOf(oldText, index + 1) >= 0) throw new Error('The text to replace must occur exactly once');
      await this.workspace.write(path, prior.slice(0, index) + newText + prior.slice(index + oldText.length), prior);
    },
    mkdir: async path => { await this.request('mkdir', { path: resolveWorkspacePath(path) }); this.changed(); },
    remove: async path => { const resolved = resolveWorkspacePath(path); await this.request('remove', { path: resolved }); this.files.delete(resolved); this.changed(); },
  };
  private files = new Map<string, string>();
  private remember(path: string, text: string) {
    this.files.delete(path); this.files.set(path, text);
    while (this.files.size > 8) this.files.delete(this.files.keys().next().value!);
  }
  cachedFile(path: string) { return this.files.get(resolveWorkspacePath(path)); }
  async execute(command: string, cwd: string, signal?: AbortSignal) {
    if (signal?.aborted) throw new Error('Stopped');
    const started = await this.request('execute', { command, cwd });
    if (typeof started.job !== 'string' || !/^[a-f0-9]{32}$/.test(started.job)) throw new Error('Invalid Linux process receipt');
    let text = '';
    for (;;) {
      const result = await this.request(signal?.aborted ? 'cancel' : 'poll', { job: started.job });
      if (typeof result.text !== 'string' || typeof result.cwd !== 'string' || (result.exit_code !== null && !Number.isInteger(result.exit_code))) throw new Error('Invalid Linux process result');
      const chunk = (result.truncated ? '\n[Earlier output truncated]\n' : '') + result.text;
      if (chunk) { text = (text + chunk).slice(-64000); this.output(chunk); }
      if (result.exit_code !== null) {
        this.files.clear(); this.changed();
        if (signal?.aborted) throw new Error('Stopped');
        return { text, cwd: result.cwd, exitCode: result.exit_code as number };
      }
      await new Promise<void>(resolve => setTimeout(resolve, 200));
    }
  }
}

export class LinuxTerminal {
  cwd = '/home/mobile';
  constructor(private readonly guest: LinuxComputer, private readonly open: (url: string) => Promise<string>) {}
  async execute(command: string, signal?: AbortSignal) {
    if (!command.trim() || command.length > 16000 || command.includes('\0')) throw new Error('Enter a command (maximum 16000 characters)');
    if (command.trim() === 'clear') return '';
    if (command.trim() === 'help') return `Bash in ARM64 Linux. Native packages and subprocesses run in this computer.\nUse open ${this.guest.origin} to view the guest server on port 8000.\ncodex exec "request" uses the existing native agent and account.`;
    if (/^open\s/.test(command.trim())) {
      const words = tokenizeCommand(command); if (words.length !== 2) throw new Error('Use open <website-url>');
      return this.open(words[1]);
    }
    const result = await this.guest.execute(command, this.cwd, signal); this.cwd = result.cwd;
    if (result.exitCode !== 0) throw new Error(result.text || `Command exited with status ${result.exitCode}`);
    return result.text;
  }
}

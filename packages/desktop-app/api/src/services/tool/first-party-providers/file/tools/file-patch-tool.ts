import { commitText, requireAbsent, reserveFileWrites } from '../file-write-reservation';
import { CallToolResult } from '@aglit-ai/types';
import * as fs from 'fs';
import * as path from 'path';
import { TerminalService } from '../../../../core/terminal/terminal-automation-service';
import { getCodexNativeIoService } from '../../../../provider/codex-native-io-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import {
  assertPathAllowedForRead, assertPathAllowedForWrite, createSessionFileBackup,
  createTextAssetEventMetadata, ensureTerminalSessionForFileOps,
  inferTextFormatFromPath, normalizeInputPath, resolveAbsoluteFilePath,
} from '../file-tool-service';
import { createBoundedMutationPreview, textSha256 } from '../file-mutation-safety';
import { FileEditorUIService } from '../file-editor-ui-service';

/** Native Codex owns patch interpretation. This layer only authorizes the exact
 * path headers, saves recovery copies, and publishes the existing file stream. */
export class FilePatchTool {
  get name(): string { return 'p1_file'; }
  get id(): string { return 'p1_file'; }

  private prepare(patch: unknown, terminal: TerminalService, windowId: string) {
    if (typeof patch !== 'string' || !patch.trim()) throw new Error('patch is required.');
    const lines = patch.replace(/\r\n/g, '\n').trimEnd().split('\n');
    if (lines[0] !== '*** Begin Patch' || lines.at(-1) !== '*** End Patch') {
      throw new Error('Patch requires Begin Patch and End Patch delimiters.');
    }
    const paths = new Map<string, 'add' | 'delete' | 'update' | 'move'>();
    const moveSources = new Map<string, string>();
    let updateSource: string | undefined;
    let operations = 0;
    let previousOperation: string | undefined;
    const rewritten = lines.map((line, index) => {
      const match = /^\*\*\* (Add File|Delete File|Update File|Move to): (.+)$/.exec(line);
      if (!match) {
        if (line.startsWith('*** ') && index !== 0 && index !== lines.length - 1 && line !== '*** End of File') {
          throw new Error('Unknown patch header.');
        }
        return line;
      }
      const kind = match[1] === 'Add File' ? 'add' : match[1] === 'Delete File' ? 'delete' : match[1] === 'Move to' ? 'move' : 'update';
      if (kind === 'move' && previousOperation !== 'update') throw new Error('Move to requires an Update File header.');
      if (kind !== 'move') { operations++; previousOperation = kind; }
      const normalized = normalizeInputPath(match[2]);
      if (!normalized) throw new Error('Empty patch path.');
      const absolute = resolveAbsoluteFilePath(normalized, terminal, windowId);
      assertPathAllowedForWrite(terminal, windowId, absolute);
      // Existing files require a read grant because backups and proof expose them.
      if (fs.existsSync(absolute) || kind === 'delete' || kind === 'update') {
        assertPathAllowedForRead(terminal, windowId, absolute);
      }
      if (fs.existsSync(absolute) && !fs.statSync(absolute).isFile()) throw new Error('Patch targets must be files.');
      if ((kind === 'add' || kind === 'move') && fs.existsSync(absolute)) throw new Error('Patch destination already exists.');
      if (paths.has(absolute)) throw new Error('Each patch path may be targeted only once.');
      if (kind === 'move' && updateSource) moveSources.set(absolute, updateSource);
      if (kind === 'update') updateSource = absolute;
      paths.set(absolute, kind);
      return `*** ${match[1]}: ${absolute}`;
    });
    if (!operations) throw new Error('Patch has no file operations.');
    return { patch: rewritten.join('\n'), paths, operations, moveSources };
  }

  async execute(terminal: TerminalService, args: any, context?: ToolExecutionContext): Promise<CallToolResult> {
    let release: (() => void) | undefined;
    try {
      const { sessionId, windowId } = await ensureTerminalSessionForFileOps(terminal, context, args?.windowId);
      const prepared = this.prepare(args?.patch, terminal, windowId);
      release = await reserveFileWrites(prepared.paths.keys());
      const io = getCodexNativeIoService();
      const before = new Map<string, Buffer | null>();
      const backups = new Map<string, string>();
      for (const filePath of prepared.paths.keys()) {
        const buffer = fs.existsSync(filePath) ? await io.readFile(filePath) : null;
        before.set(filePath, buffer);
        if (buffer) {
          const backup = await createSessionFileBackup({ sourcePath: filePath, employeeId: context?.employeeId ?? 'default', sessionId });
          if (!backup) throw new Error(`Cannot back up ${filePath}.`);
          backups.set(filePath, backup);
        }
      }
      const cwd = terminal.getSession(windowId)?.workingDirectory;
      if (!cwd) throw new Error('Patch permission scope has no working directory.');
      const policyGrant = await terminal.getNativePatchGrant(windowId, context!.employeeId!, sessionId);
      const writableRoots = [...new Set([...prepared.paths.keys()].map(filePath => {
        // Native sandbox grants must name an existing directory; a missing nested
        // parent cannot authorize creation of that parent on its own.
        let directory = path.dirname(filePath);
        while (!fs.existsSync(directory) || !fs.statSync(directory).isDirectory()) {
          const parent = path.dirname(directory);
          if (parent === directory) throw new Error('Cannot resolve native patch write root.');
          directory = parent;
        }
        assertPathAllowedForWrite(terminal, windowId, directory);
        return directory;
      }))];
      // Reject concurrent edits between the native read and backup/preflight boundary.
      for (const [filePath, buffer] of before) {
        if (buffer && !buffer.equals(await io.readFile(filePath))) throw new Error(`File changed during patch preparation: ${filePath}`);
        if (!buffer) await requireAbsent(filePath);
      }
      try {
        const result = await io.executePatch(prepared.patch, cwd, writableRoots, policyGrant);
        if (result.exitCode !== 0) throw new Error(result.stderr || result.stdout || 'Native patch failed.');
        // Codex may produce mixed newlines when replacement lines are LF in a
        // CRLF file. Preserve Aglit's existing-file newline contract after the
        // native engine computes the edit (including moved existing files).
        for (const [filePath, kind] of prepared.paths) {
          if (kind !== 'update' && kind !== 'move') continue;
          if (!fs.existsSync(filePath)) continue;
          const original = before.get(prepared.moveSources.get(filePath) ?? filePath);
          if (!original) continue;
          const oldText = original.toString('utf8');
          const nativeText = (await io.readFile(filePath)).toString('utf8');
          let restored = oldText.includes('\r\n') ? nativeText.replace(/\r?\n/g, '\r\n') : nativeText;
          if (!oldText.endsWith('\n')) restored = restored.replace(/\r?\n$/, '');
          if (restored !== nativeText) {
            assertPathAllowedForWrite(terminal, windowId, filePath);
            await commitText(io, filePath, nativeText, restored);
          }
        }
      } catch (error: any) {
        if (error?.indeterminate === true) {
          throw new Error(`Native patch completion is unknown; no retry or rollback was attempted. Inspect these paths and backups before continuing: ${[...backups.entries()].map(([source, backup]) => `${source} -> ${backup}`).join(', ')}`);
        }
        // A partial native patch does not identify which bytes still belong
        // to this operation. Blind rollback can erase a concurrent writer.
        const changed = [];
        for (const [file, original] of before) {
          try {
            if (original) {
              if (!original.equals(await io.readFile(file))) changed.push(file);
            } else await requireAbsent(file);
          } catch { changed.push(file); }
        }
        if (changed.length) {
          throw Error(`Delivery unconfirmed. Review partial changes before retrying: ${changed.join(', ')}. Backups: ${[...backups.values()].join(', ')}`);
        }
        throw error;
      }
      const assetEvents = [];
      const diffPreview = createBoundedMutationPreview(args.patch);
      for (const [filePath, kind] of prepared.paths) {
        const exists = kind !== 'delete' && ![...prepared.moveSources.values()].includes(filePath);
        if (!exists) await requireAbsent(filePath);
        const content = exists ? (await io.readFile(filePath)).toString('utf8') : '';
        const preview = createBoundedMutationPreview(content);
        assetEvents.push({ filePath, assetEvent: createTextAssetEventMetadata({
          filePath, message: exists ? 'Patched file' : 'Deleted file', content: preview.content,
          format: inferTextFormatFromPath(filePath), metadata: {
            operation: 'file_patch', patchOperation: kind, backupPath: backups.get(filePath),
            eventId: `patch-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            diffText: diffPreview.content, diffFormat: 'patch',
            diffIsPartial: diffPreview.isPartial, diffTotalBytes: diffPreview.totalBytes,
            diffReturnedBytes: diffPreview.returnedBytes,
            beforeSha256: before.get(filePath) ? textSha256(before.get(filePath)!.toString('utf8')) : undefined,
            afterSha256: exists ? textSha256(content) : undefined,
            contentIsPartial: preview.isPartial, contentTotalBytes: preview.totalBytes,
            contentReturnedBytes: preview.returnedBytes, sha256: exists ? textSha256(content) : undefined,
          },
        }) });
      }
      const filePath = assetEvents[0]?.filePath;
      const result: CallToolResult = { content: [{ type: 'text', text: `Applied native Codex patch with ${prepared.operations} operations across ${prepared.paths.size} paths.` }], isError: false,
        _meta: { sessionId, windowId, filePath, action: 'file_patch', assetEvent: assetEvents[0]?.assetEvent, assetEvents,
          patchPreview: args.patch, patchSizeBytes: Buffer.byteLength(args.patch, 'utf8'), patchLineCount: args.patch.split('\n').length,
          operationCount: prepared.operations, changedFileCount: prepared.paths.size, backupPaths: Object.fromEntries(backups), executionBackend: 'codex-native' } };
      if (args.open_in_ide === true && filePath && fs.existsSync(filePath)) {
        const opened = await FileEditorUIService.openInEditor({ filePath, line: 1 });
        if (opened.success && opened.ide) (result._meta as any).openedInIDE = opened.ide;
      }
      return result;
    } catch (error: any) {
      return { content: [{ type: 'text', text: `Failed to apply patch: ${error?.message ?? String(error)}` }], isError: true,
        _meta: { action: 'file_patch', error: error?.message ?? String(error), executionBackend: 'codex-native' } };
    } finally {
      release?.();
    }
  }

  getToolPreview(_terminal: TerminalService, args: any): { previewDiff: string } | null {
    // Approval previews display caller-supplied text only. Path authorization and
    // native filesystem reads happen at execution under the resolved scope.
    if (typeof args?.patch !== 'string' || !args.patch.trim()) return null;
    return { previewDiff: createBoundedMutationPreview(args.patch).content };
  }
}

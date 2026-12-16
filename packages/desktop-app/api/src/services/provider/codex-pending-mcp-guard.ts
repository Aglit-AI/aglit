import fs from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';
import { applyLegacyCancellationOverlay } from './native-mcp-legacy-cancel';
import { inspectApprovalProjection } from '@aglit-ai/runtime-api/node/approvals/native-mcp-approval-projection';
import { persistNativeMcpOwner, bindNativeMcpThread, persistNativeMcpClose, type NativeMcpOwner } from './codex-pending-mcp-ownership';

export interface CodexPendingMcpGuard {
  command: string;
  statePath: string;
}

const STOP_SCRIPT = [
  "const fs = require('fs');",
  'let pending;',
  'try {',
  "const read = file => { const ids = JSON.parse(fs.readFileSync(file, 'utf8')); if (!Array.isArray(ids) || ids.some(id => typeof id !== 'string')) throw new Error('Invalid pending state'); return ids; };",
  'pending = read(process.argv[2]);',
  'pending = (' + applyLegacyCancellationOverlay.toString() + ')(process.argv[2], pending, (' + inspectApprovalProjection.toString() + '));',
  "const generations = process.argv[2] + '.generations';",
  "for (const name of fs.readdirSync(generations)) {",
  "if (!/^[a-f0-9-]{36}\\.json$/.test(name)) throw new Error('Invalid pending generation');",
  "pending.push(...read(require('path').join(generations, name)));",
  '}',
  '} catch {',
  "process.stdout.write(JSON.stringify({decision:'block',reason:'Cannot verify pending MCP calls. Do not finalize before their completion is confirmed.'}));",
  'process.exit(0);',
  '}',
  'if (pending.length) process.stdout.write(JSON.stringify({',
  "decision:'block',",
  "reason:'Native MCP bookkeeping is pending. Use functions.wait only for an actual yielded functions.exec cell in this invocation. A bookkeeping item ID or cell-not-found result is not completion proof. Without an actual cell, preserve the record and use supported audited ownership inspection/recovery; do not repeat missing-cell waits or request the same approval again.'",
  '}));',
].join('\n');

export function createCodexPendingMcpGuard(
  home: string,
  resolvedNodePath: string,
  hookHome: string
): CodexPendingMcpGuard {
  const statePath = path.join(home, 'pending-native-mcp.json');
  const scriptPath = path.join(home, 'pending-native-mcp-stop.cjs');
  fs.mkdirSync(statePath + '.generations', { recursive: true });
  // This state contains only native invocation ids, never tool arguments or secrets.
  fs.writeFileSync(scriptPath, STOP_SCRIPT);
  return {
    statePath,
    // The state file is created after admission. A Windows short alias appears
    // only then, changing the resident fingerprint and breaking suffix lookups
    // such as .generations. Always quote the original state path.
    command: [resolvedNodePath, path.join(hookHome, path.basename(scriptPath)), statePath]
      .map(value => '"' + value + '"')
      .join(' '),
  };
}

export function writeCodexPendingMcpCalls(statePath: string, ids: ReadonlySet<string>): void {
  const temporaryPath = statePath + '.tmp';
  fs.writeFileSync(temporaryPath, JSON.stringify([...ids]));
  const retryDelays = [10, 25, 50, 100];
  for (let attempt = 0; ; attempt++) {
    try {
      fs.renameSync(temporaryPath, statePath);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (process.platform !== 'win32' || !['EPERM', 'EACCES', 'EBUSY'].includes(code ?? '')) throw error;
      if (attempt === retryDelays.length) {
        console.warn('[Codex pending MCP] Rename remains blocked; pending state is unverified until the next write.', code);
        return;
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, retryDelays[attempt]);
    }
  }
}

export interface CodexPendingMcpGeneration {
  readonly id: string;
  write(ids: ReadonlySet<string>): void;
  bindThread(threadId: string): void;
  retireAfterProcessExit(code: number | null, signal: NodeJS.Signals | null): void;
}

/** Each native child owns a non-reusable file; no generation overwrites another. */
export function beginCodexPendingMcpGeneration(statePath: string, binding?: Omit<NativeMcpOwner, 'schemaVersion' | 'generationId'>): CodexPendingMcpGeneration {
  const directory = statePath + '.generations';
  fs.mkdirSync(directory, { recursive: true });
  // Legacy unresolved entries have no trustworthy owner. Preserve them fail-closed.
  try {
    fs.writeFileSync(statePath, '[]', { flag: 'wx' });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
  const id = randomUUID();
  const ownedPath = path.join(directory, id + '.json');
  fs.writeFileSync(ownedPath, '[]', { flag: 'wx' });
  const owner: NativeMcpOwner | null = binding ? { schemaVersion: 2, generationId: id, ...binding } : null;
  if (owner) persistNativeMcpOwner(statePath, owner);
  let retired = false;
  return {
    id,
    write(ids) {
      if (retired) throw new Error('Native MCP generation is terminal');
      writeCodexPendingMcpCalls(ownedPath, ids);
    },
    bindThread(threadId) {
      if (retired) throw new Error('Native MCP generation is terminal');
      if (owner) bindNativeMcpThread(statePath, id, threadId);
    },
    retireAfterProcessExit(code, signal) {
      if (retired) return;
      // A launcher close is not evidence that its native descendant terminated.
      // Reject before writing terminal evidence or removing any pending state.
      if (!owner || owner.processRole !== 'native') throw new Error('Native MCP child ownership is unknown');
      persistNativeMcpClose(statePath, id, owner, code, signal);
      fs.rmSync(ownedPath + '.tmp', { force: true });
      fs.unlinkSync(ownedPath);
      retired = true;
    },
  };
}

import fs from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';
import { PathManager } from '../../utils/path-manager';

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
  "reason:'An MCP call is still running or awaiting approval. A yielded functions.exec cell is not a tool result. Keep calling functions.wait on that cell until it completes; do not finalize or ask for the same approval again.'",
  '}));',
].join('\n');

export function createCodexPendingMcpGuard(
  home: string,
  nodeExecutable: string
): CodexPendingMcpGuard {
  const statePath = path.join(home, 'pending-native-mcp.json');
  const scriptPath = path.join(home, 'pending-native-mcp-stop.cjs');
  fs.mkdirSync(statePath + '.generations', { recursive: true });
  // This state contains only native invocation ids, never tool arguments or secrets.
  fs.writeFileSync(scriptPath, STOP_SCRIPT);
  return {
    statePath,
    command: [nodeExecutable, scriptPath, statePath]
      .map(value => '"' + PathManager.getShortPath(value) + '"')
      .join(' '),
  };
}

export function writeCodexPendingMcpCalls(statePath: string, ids: ReadonlySet<string>): void {
  const temporaryPath = statePath + '.tmp';
  fs.writeFileSync(temporaryPath, JSON.stringify([...ids]));
  fs.renameSync(temporaryPath, statePath);
}

export interface CodexPendingMcpGeneration {
  readonly id: string;
  write(ids: ReadonlySet<string>): void;
  retireAfterProcessExit(): void;
}

/** Each native child owns a non-reusable file; no generation overwrites another. */
export function beginCodexPendingMcpGeneration(statePath: string): CodexPendingMcpGeneration {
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
  let retired = false;
  return {
    id,
    write(ids) {
      if (retired) throw new Error('Native MCP generation is terminal');
      writeCodexPendingMcpCalls(ownedPath, ids);
    },
    retireAfterProcessExit() {
      if (retired) return;
      // Only the owning child's confirmed close path may invoke this operation.
      fs.rmSync(ownedPath + '.tmp', { force: true });
      fs.unlinkSync(ownedPath);
      retired = true;
    },
  };
}

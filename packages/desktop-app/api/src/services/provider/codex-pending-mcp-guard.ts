import fs from 'fs';
import path from 'path';
import { PathManager } from '../../utils/path-manager';

export interface CodexPendingMcpGuard {
  command: string;
  statePath: string;
}

const STOP_SCRIPT = [
  "const fs = require('fs');",
  'let pending;',
  'try {',
  "pending = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));",
  "if (!Array.isArray(pending) || pending.some(id => typeof id !== 'string')) throw new Error('Invalid pending state');",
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

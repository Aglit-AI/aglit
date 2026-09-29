import * as fs from 'fs';
import * as path from 'path';

export function hasUnfinishedCodexTool(log: string): boolean {
  const pending = new Set<string>();
  for (const line of log.split('\n')) {
    if (!line.startsWith('[STDOUT] ')) continue;
    try {
      const event = JSON.parse(line.slice(9));
      if (event.type === 'thread.started') pending.clear();
      if (event.item?.type !== 'mcp_tool_call' || typeof event.item.id !== 'string') continue;
      if (event.type === 'item.started') pending.add(event.item.id);
      if (event.type === 'item.completed') pending.delete(event.item.id);
    } catch {
      /* A live writer can leave the last line incomplete. */
    }
  }
  return pending.size > 0;
}

export async function waitForCodexToolBoundary(
  sessionPath: string,
  timeoutMs = 15000
): Promise<boolean> {
  const logPath = path.join(sessionPath, 'codex-cli.log');
  const deadline = Date.now() + timeoutMs;
  do {
    let log: string;
    try {
      const fd = fs.openSync(logPath, 'r');
      try {
        const size = fs.fstatSync(fd).size;
        const buffer = Buffer.alloc(Math.min(size, 1024 * 1024));
        fs.readSync(fd, buffer, 0, buffer.length, size - buffer.length);
        log = buffer.toString('utf8');
      } finally {
        fs.closeSync(fd);
      }
    } catch {
      return false;
    }
    // A truncated tail without an invocation boundary cannot prove that an older
    // tool start has a matching completion. Fail closed instead of losing history.
    if (log.includes('"type":"thread.started"') && !hasUnfinishedCodexTool(log)) return true;
    await new Promise(resolve => setTimeout(resolve, 50));
  } while (Date.now() < deadline);
  return false;
}

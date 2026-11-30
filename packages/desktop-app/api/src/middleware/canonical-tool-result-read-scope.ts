import { employeeStoragePath } from '@aglit-ai/runtime-api/node/identity/installed-employee-identity';
import fs from 'node:fs';
import path from 'node:path';
import { isPendingNativeApprovalRecord } from '../services/tool/deferred-tool-result-contract';
import { assertCanonicalChatScope } from '@aglit-ai/runtime-api/node/conversations/canonical-chat-scope';
import { MAX_DURABLE_JSON_BYTES } from '@aglit-ai/runtime-api/node/approvals/native-mcp-durable-json-limits';
import { readSessionExecutionEntries } from '@aglit-ai/runtime-api/node/conversations/session-timeline-log';

/** Admit a finished execution recorded only in the caller's own session
 * timeline (for example after its tool-use receipt file was compacted).
 * Session ownership is checked first; pending or executing entries never pass. */
export async function isOwnedTimelineToolResult(input: {
  userDataPath: string;
  employeeId: string;
  sessionId: string;
  deviceId: string;
  toolExecutionId: string;
}): Promise<boolean> {
  const safeId = (value: string) => /^[A-Za-z0-9][A-Za-z0-9_-]{0,255}$/.test(value);
  if (![input.employeeId, input.sessionId, input.toolExecutionId].every(safeId))
    throw Error('Closed tool result identity required');
  assertCanonicalChatScope({ userDataPath: input.userDataPath, sessionId: input.sessionId,
    authorizedEmployeeId: input.employeeId, authorizedDeviceId: input.deviceId, requirePersistedScope: true });
  const root = fs.realpathSync(input.userDataPath);
  for (const sessionPath of [path.join(root, 'sessions', input.sessionId),
    employeeStoragePath(root, input.employeeId, 'sessions', input.sessionId)]) {
    if (!fs.existsSync(sessionPath)) continue;
    const entries = await readSessionExecutionEntries(sessionPath, input.toolExecutionId);
    if (!entries.length) continue;
    // A start record (isExecuting true) precedes the completed record for the
    // same ID; require a completed record owned by this employee.
    return entries.some(entry => {
      const metadata = (entry as Record<string, any>).metadata;
      return metadata?.isExecuting === false && metadata.employeeId === input.employeeId &&
        metadata.status !== 'pending' && (entry as Record<string, any>).role === 'tool';
    });
  }
  return false;
}

/** Admit an owned execution receipt, never an execution/approval ID by itself.
 * Native pending approvals keep their existing authorization path. */
export function isOwnedToolResult(input: {
  userDataPath: string;
  employeeId: string;
  sessionId: string;
  deviceId: string;
  workspaceId?: string;
  toolExecutionId: string;
  requireUniqueMatch?: boolean;
}): boolean {
  const safeId = (value: string) => /^[A-Za-z0-9][A-Za-z0-9_-]{0,255}$/.test(value);
  if (![input.employeeId, input.sessionId, input.toolExecutionId].every(safeId))
    throw Error('Closed tool result identity required');
  assertCanonicalChatScope({ userDataPath: input.userDataPath, sessionId: input.sessionId,
    authorizedEmployeeId: input.employeeId, authorizedDeviceId: input.deviceId, requirePersistedScope: true });
  const root = fs.realpathSync(input.userDataPath);
  const samePath = (left: string, right: string) => process.platform === 'win32'
    ? left.toLowerCase() === right.toLowerCase() : left === right;
  const suffix = `_${input.toolExecutionId}.json`;
  // Match handleViewToolResult's canonical/top-level then agent-owned precedence.
  for (const sessionPath of [path.join(root, 'sessions', input.sessionId),
    employeeStoragePath(root, input.employeeId, 'sessions', input.sessionId)]) {
    const directory = path.join(sessionPath, 'tool-use');
    let names: string[];
    try {
      // Bound enumeration without changing the handler's latest-match selection.
      const entries = fs.opendirSync(directory);
      names = [];
      try {
        let entry: fs.Dirent | null;
        while ((entry = entries.readSync()) !== null) {
          if (names.length >= 10_000) throw Error('Bounded tool result directory required');
          names.push(entry.name);
        }
      } finally { entries.closeSync(); }
    }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue; throw error; }
    if (!samePath(fs.realpathSync(directory), directory)) throw Error('Original tool result directory required');
    const matches = names.filter(name => name.endsWith(suffix)).map(name => {
      const file = path.join(directory, name), stamp = fs.lstatSync(file);
      if (!stamp.isFile() || stamp.isSymbolicLink() || stamp.nlink !== 1 ||
          typeof process.getuid === 'function' && (stamp.uid !== process.getuid() || (stamp.mode & 0o022) !== 0))
        throw Error('Original tool result file required');
      return { file, name, stamp };
    }).sort((a, b) => b.stamp.mtimeMs - a.stamp.mtimeMs);
    if (!matches.length) continue;
    // WaitTool selects by filename while result reads select by mtime. An
    // ambiguous wait must never observe or orphan-mark an unverified receipt.
    if (input.requireUniqueMatch && matches.length !== 1)
      throw Error('Unambiguous original wait receipt required');
    const selected = matches[0];
    if (selected.stamp.size > MAX_DURABLE_JSON_BYTES) throw Error('Bounded tool result required');
    const fd = fs.openSync(selected.file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
    let record: Record<string, any>;
    try {
      const before = fs.fstatSync(fd), bytes = Buffer.alloc(MAX_DURABLE_JSON_BYTES + 1);
      let length = 0, count = 0;
      while (length < bytes.length && (count = fs.readSync(fd, bytes, length, bytes.length - length, null)) > 0) length += count;
      const after = fs.fstatSync(fd);
      if (length > MAX_DURABLE_JSON_BYTES || before.ino !== selected.stamp.ino || before.dev !== selected.stamp.dev ||
          before.size !== selected.stamp.size || before.mtimeMs !== selected.stamp.mtimeMs || before.ctimeMs !== selected.stamp.ctimeMs ||
          before.ino !== after.ino || before.size !== after.size ||
          before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs)
        throw Error('Tool result changed during admission');
      record = JSON.parse(bytes.subarray(0, length).toString('utf8'));
    } finally { fs.closeSync(fd); }
    const metadata = record.metadata;
    if (isPendingNativeApprovalRecord(record)) return false;
    if (!metadata || typeof metadata.isExecuting !== 'boolean') throw Error('Stored tool execution receipt required');
    if (record.deviceId !== input.deviceId || metadata.employeeId !== input.employeeId ||
        record.response?._meta?.executionId !== undefined && record.response._meta.executionId !== input.toolExecutionId ||
        metadata.toolUseFileName !== selected.name ||
        typeof metadata.toolUseFilePath !== 'string' || !samePath(metadata.toolUseFilePath, selected.file) ||
        [record.workspaceId, metadata.workspaceId].some(value => value !== undefined && value !== input.workspaceId))
      throw Error('Stored tool result ownership denied');
    const current = fs.lstatSync(selected.file);
    if (current.ino !== selected.stamp.ino || current.dev !== selected.stamp.dev ||
        current.size !== selected.stamp.size || current.mtimeMs !== selected.stamp.mtimeMs ||
        current.ctimeMs !== selected.stamp.ctimeMs) throw Error('Tool result changed before admission');
    return true;
  }
  return false;
}

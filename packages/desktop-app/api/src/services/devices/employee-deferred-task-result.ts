import { employeeStoragePath } from '@aglit-ai/runtime-api/node/identity/installed-employee-identity';
import { createHash } from 'node:crypto';
import { promises as fs, constants } from 'node:fs';
import path from 'node:path';
import type { EmployeeDeferredResultRequest } from '@aglit-ai/types/employee-task-delegation';
import { isPendingNativeApprovalRecord } from '../tool/deferred-tool-result-contract';

const MAX_RESULT_BYTES = 4 * 1024 * 1024;

export async function readEmployeeDeferredTaskResult(
  userDataPath: string,
  employeeId: string,
  request: EmployeeDeferredResultRequest
): Promise<Record<string, unknown>> {
  const sessionId = `${request.taskId}-peer-${createHash('sha256').update(JSON.stringify([
    request.delegation.sourceDeviceId, request.delegation.originSessionId,
  ])).digest('hex').slice(0, 16)}`;
  const toolUseDir = employeeStoragePath(userDataPath, employeeId, 'sessions', sessionId, 'tool-use');
  const suffix = `_${request.toolExecutionId}.json`;
  const entries = (await fs.readdir(toolUseDir)).filter(name => name.endsWith(suffix));
  if (entries.length !== 1) throw new Error('Exact employee execution unavailable');
  const filePath = path.join(toolUseDir, entries[0]);
  const before = await fs.lstat(filePath);
  if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1 || before.size > MAX_RESULT_BYTES)
    throw new Error('Employee execution record unavailable');
  const handle = await fs.open(filePath, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  let record: Record<string, unknown>;
  try {
    const bytes = Buffer.alloc(MAX_RESULT_BYTES + 1);
    let count = 0;
    while (count < bytes.length) {
      const next = await handle.read(bytes, count, bytes.length - count, null);
      if (!next.bytesRead) break;
      count += next.bytesRead;
    }
    const after = await handle.stat();
    if (count > MAX_RESULT_BYTES || count !== before.size || after.size !== before.size ||
        after.ino !== before.ino || after.dev !== before.dev || after.mtimeMs !== before.mtimeMs)
      throw new Error('Employee execution record changed');
    record = JSON.parse(bytes.subarray(0, count).toString('utf8')) as Record<string, unknown>;
  } finally { await handle.close(); }
  const recordedRequest = record.request as Record<string, unknown> | undefined;
  const argumentsValue = recordedRequest?.arguments as Record<string, unknown> | undefined;
  const metadata = record.metadata as Record<string, unknown> | undefined;
  if (
    recordedRequest?.toolName !== 'p1_task' ||
    argumentsValue?.action !== 'get_run' ||
    argumentsValue.taskId !== request.taskId ||
    argumentsValue.runId !== request.runId ||
    metadata?.employeeId !== employeeId ||
    (metadata.id !== undefined && metadata.id !== request.toolExecutionId) ||
    (metadata.sessionId !== undefined && metadata.sessionId !== sessionId)
  ) throw new Error('Employee execution scope mismatch');
  if (metadata.isExecuting !== false || isPendingNativeApprovalRecord(record)) {
    return { status: 'pending', toolExecutionId: request.toolExecutionId };
  }
  const response = record.response as Record<string, unknown> | undefined;
  if (!response || !Array.isArray(response.content))
    throw new Error('Employee execution result unavailable');
  return {
    status: record.isError === true || response.isError === true ? 'failed' : 'completed',
    toolExecutionId: request.toolExecutionId,
    response,
  };
}
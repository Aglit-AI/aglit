import type { SessionTodoService } from './session-todo-service';

// Project only checklist fields. Never send queued messages, host paths, raw
// tool output or arbitrary metadata as part of a supervisor read.
export async function chatChecklist(service: SessionTodoService, employeeId: string, sessionId: string) {
  try {
    const items = (await service.list(employeeId, sessionId)).filter(item => !item.type || item.type === 'todo');
    const prefix = `/session-assets/${employeeId}/${sessionId}/`;
    const todos = [];
    let remaining = 256 * 1024;
    for (const item of items) {
      const { id, content, status, updatedAt, completedAt, completionSummary, cancelledReason, proof } = item;
      const asset = [proof?.assetUri, proof?.framePath].find(uri => typeof uri === 'string' &&
        uri.startsWith(prefix) && !/[\\\x00-\x1f]/.test(uri) && !uri.split('/').includes('..'));
      const row = { id, content, status, updatedAt, completedAt, completionSummary, cancelledReason,
        proof: proof ? { id: proof.id, toolName: proof.toolName, success: proof.success,
          description: proof.description, timestamp: proof.timestamp, mimeType: proof.mimeType,
          assetUri: asset ?? null } : null };
      remaining -= Buffer.byteLength(JSON.stringify(row)) + 1;
      if (remaining < 0) break;
      todos.push(row);
    }
    return { todos, total: items.length, truncated: todos.length < items.length };
  } catch {
    // A missing checklist must not hide replies or look like zero open work.
    return null;
  }
}

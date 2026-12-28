import type { ReassignmentProject } from '../devices/task-reassignment-project';

export interface CompletionTask {
  name: string;
  message: string;
  status: 'active' | 'draft';
}
export interface CompletionFields {
  onComplete?: CompletionTask;
  onCompleteTaskId?: string;
  completionOf?: string;
  completionProject?: ReassignmentProject;
}

export function parseCompletionTask(input: unknown): CompletionTask | undefined {
  if (input === undefined) return;
  const value = input as Record<string, unknown>;
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).some(key => !['name','message','status'].includes(key)) ||
      typeof value.name !== 'string' || !value.name.trim() || value.name.length > 100 ||
      /[\x00-\x1f\x7f]/.test(value.name) ||
      typeof value.message !== 'string' || !value.message.trim() || value.message.length > 20000 ||
      value.message.includes('{{') || value.name.includes('{{') ||
      (value.status !== undefined && value.status !== 'draft' && value.status !== 'active')) {
    throw Error('onComplete requires a name, a literal message and optional active or draft status.');
  }
  return { name:value.name.trim(), message:value.message.trim(), status:value.status ?? 'active' };
}

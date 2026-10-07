import type { Task } from '@aglit-ai/types';

/** Presentation filter only. The catalogue must already be authorized. */
export function projectMatchesUser(
  project: Pick<Task, 'requestedByEmail'>,
  userEmail: string
): boolean {
  return taskMatchesCreator(project, userEmail);
}

export function taskMatchesCreator(
  task: { requestedByEmail?: unknown },
  userEmail: string
): boolean {
  const email = userEmail.trim().toLowerCase();
  return Boolean(
    email &&
    typeof task.requestedByEmail === 'string' &&
    task.requestedByEmail.trim().toLowerCase() === email
  );
}

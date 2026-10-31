import type { Task } from '@aglit-ai/types';

/** Presentation filter only. The catalogue must already be authorized. */
export function projectMatchesUser(
  project: Pick<Task, 'requestedByEmail' | 'participantEmails'>,
  userEmail: string
): boolean {
  return taskMatchesCreator(project, userEmail);
}

export function taskMatchesCreator(
  task: { requestedByEmail?: unknown; participantEmails?: unknown },
  userEmail: string
): boolean {
  const email = userEmail.trim().toLowerCase();
  if (!email) return false;
  // The backend resolves parent/Project membership before returning the authorized page.
  if (Array.isArray(task.participantEmails)) {
    return task.participantEmails.some(value =>
      typeof value === 'string' && value.trim().toLowerCase() === email
    );
  }
  return Boolean(
    email &&
    typeof task.requestedByEmail === 'string' &&
    task.requestedByEmail.trim().toLowerCase() === email
  );
}

import type { Task } from '@aglit-ai/types';

/** Presentation filter only. The catalogue must already be authorized. */
export function projectMatchesUser(
  project: Pick<Task, 'requestedByEmail'>,
  userEmail: string
): boolean {
  const email = userEmail.trim().toLowerCase();
  return Boolean(email && project.requestedByEmail?.trim().toLowerCase() === email);
}

export class ReassignmentProjectAccessError extends Error {
  constructor(cause: unknown) {
    super('Could not open the registered project on the receiving computer', { cause });
  }
}

export function reportUnexpectedDelegatedProjectError(projectId: string, error: unknown): string {
  console.error('[TaskTool] Delegated project verification failed', { projectId, error });
  if (error instanceof ReassignmentProjectAccessError) {
    return 'The receiving computer could not open the registered project. Open it in Sync on the receiver, complete any Remote Access verification, and retry once it opens.';
  }
  return 'The receiving computer could not read the project registration. Check that it is signed in and can list projects in Sync. If it still fails, check the receiver log for “Delegated project verification failed”.';
}

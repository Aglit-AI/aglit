export class ReassignmentProjectAccessError extends Error {
  constructor(cause: unknown) {
    super('Could not open the registered project on the receiving computer', { cause });
  }
}

export function reportUnexpectedDelegatedProjectError(projectId: string, error: unknown): string {
  if (error instanceof ReassignmentProjectAccessError) {
    const cause = error.cause instanceof Error ? error.cause.message : undefined;
    const stage = cause === 'SSH tunnel request failed (HTTP 403)' ? 'ssh-open'
      : cause?.startsWith('macOS could not mount the encrypted SMB share') ? 'encrypted-smb-mount'
      : cause === 'Enter the Remote Access code in project Sync settings.' ? 'remote-access-verification'
      : 'project-access';
    console.error('[TaskTool] Delegated project verification failed', { projectId, stage, error });
    if (stage === 'ssh-open') {
      return 'The receiving computer could not open an SSH tunnel to the project source (HTTP 403). Check the source computer’s SSH tunnel logs.';
    }
    if (stage === 'encrypted-smb-mount') {
      return 'The receiving Mac could not mount the encrypted project share. Check the receiving computer’s project mount logs.';
    }
    return 'The receiving computer could not open the registered project. Open it in Sync on the receiver, complete any Remote Access verification, and retry once it opens.';
  }
  console.error('[TaskTool] Delegated project verification failed', { projectId, error });
  return 'The receiving computer could not read the project registration. Check that it is signed in and can list projects in Sync. If it still fails, check the receiver log for “Delegated project verification failed”.';
}

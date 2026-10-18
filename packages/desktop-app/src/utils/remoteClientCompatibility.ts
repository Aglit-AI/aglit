export const REMOTE_CLIENT_UPDATE_REQUIRED = 'Update the Aglit app to connect to this employee.';

/** A missing native capability cannot be repaired by retrying the employee tunnel. */
export function isRemoteClientUpdateRequired(error: unknown): boolean {
  const message = (error instanceof Error ? error.message : typeof error === 'string' ? error : '').toLowerCase();
  return message === REMOTE_CLIENT_UPDATE_REQUIRED.toLowerCase() ||
    message.includes('native encryption bridge is unavailable') ||
    message.includes('native identity bridge is unavailable') ||
    message.includes('update aglit to load other employees on this phone');
}

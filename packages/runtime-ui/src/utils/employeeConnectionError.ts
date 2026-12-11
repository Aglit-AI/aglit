export const DISCONNECTED_COMPUTER_WARNING = 'This computer is disconnected.';
export const TEAM_PAIRING_REQUIRED_WARNING = 'This browser has not paired with this computer.';

/** These are per-computer reads. Keep task and pipeline operation errors visible. */
export function isEmployeeConnectionError(error: unknown): boolean {
  if (typeof error !== 'string' && (!error || typeof error !== 'object')) return false;
  const { status: transportStatus, httpStatus, code, message, name } =
    (typeof error === 'string' ? { message: error } : error) as {
      status?: number; httpStatus?: number; code?: string; message?: string; name?: string;
    };
  // Tool results (executeTool, taskLoadError) carry the transport status as httpStatus.
  const status = typeof transportStatus === 'number' ? transportStatus : httpStatus;
  const description = (typeof message === 'string' ? message : '').replace(/^(?:failed to execute tool|tool execution failed):\s*/i, '');
  return status === 401 || status === 403 || status === 408 ||
    status === 502 || status === 503 || status === 504 || name === 'TimeoutError' ||
    ['device_pairing_required', 'device_unavailable', 'MOBILE_DEVICE_VERIFICATION_REQUIRED'].includes(code ?? '') ||
    /^(?:connect this computer to view pipelines|pair this computer|verify this computer|failed to fetch|network request failed|offline or unreachable|unable to reach the selected desktop device|tunnel_unreachable|tunnel not ready|device_not_found|employee device unavailable|(?:remote )?device unavailable|remote tunnel unavailable|the selected computer is (?:offline|unavailable))/i.test(description);
}

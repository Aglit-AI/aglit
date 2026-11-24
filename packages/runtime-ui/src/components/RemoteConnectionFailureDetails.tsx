import type { RemoteSurfaceAuthDiagnostic } from '../utils/remoteSurfaceAuthApi';

/** Only the allowlisted response projection reaches this support surface. */
export function RemoteConnectionFailureDetails({ value }: { value: RemoteSurfaceAuthDiagnostic | null | undefined }) {
  if (!value) return null;
  const flag = (input: boolean | undefined) => input === undefined ? 'Not reported' : input ? 'Yes' : 'No';
  return <details className="w-full text-left text-xs">
    <summary className="cursor-pointer">Connection details</summary>
    <p className="mt-2">Last device authentication response.</p>
    <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 break-words">
      <dt>Endpoint</dt><dd>{value.endpoint}</dd>
      <dt>Request method</dt><dd>{value.method || 'Not reported'}</dd>
      <dt>HTTP status</dt><dd>{value.status || 'Unavailable'}</dd>
      <dt>Reason</dt><dd>{value.reason}</dd>
      <dt>Authenticated response</dt><dd>{flag(value.authenticated)}</dd>
      <dt>Two-factor verification requested</dt><dd>{flag(value.requiresTwoFactor)}</dd>
      <dt>Email sign-in requested</dt><dd>{flag(value.requiresEmail)}</dd>
    </dl>
  </details>;
}

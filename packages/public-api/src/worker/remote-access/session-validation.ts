import type { AuthorizationService } from '../../services/authorization-service';

export class RemoteAuthenticationUnavailableError extends Error {
  constructor() {
    super('Authentication is temporarily unavailable. Retry this request.');
    this.name = 'RemoteAuthenticationUnavailableError';
  }
}

/** A failed store lookup is not proof that the browser session is invalid. */
export async function validateRemotePublicSession(
  authService: Pick<AuthorizationService, 'validateSession'>,
  sessionId: string
) {
  try {
    return await authService.validateSession(sessionId, { throwOnUnavailable: true });
  } catch {
    throw new RemoteAuthenticationUnavailableError();
  }
}

export const remoteAuthenticationUnavailableResponse = (): Response =>
  Response.json(
    {
      error: 'auth_service_unavailable',
      message: 'Authentication is temporarily unavailable. Retry this request.',
    },
    { status: 503, headers: { 'Retry-After': '1', 'Cache-Control': 'no-store' } }
  );

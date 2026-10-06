import type { Request, Response } from 'express';
import { verifyRemoteWorkerIdentity } from '../utils/remote-worker-identity';
import {
  validateInvitationRuntimeInput,
  readInvitationConversation,
  prepareInvitationConversation,
  InvitationRuntimeError,
} from '../services/chat/invitation-conversation-runtime';
type Dependencies = Parameters<typeof prepareInvitationConversation>[2];
/** Mounted after consolidated remoteAccessSecurity. A signed body is additionally required for this private surface. */
export function invitationConversationHandler(options: {
  localDeviceId: () => string;
  dependencies: () => Dependencies;
}) {
  return async (
    req: Request & { remoteUser?: { email?: string }; decryptedBody?: unknown },
    res: Response
  ) => {
    const actorEmail = req.remoteUser?.email?.trim().toLowerCase();
    if (
      !actorEmail ||
      !verifyRemoteWorkerIdentity(req, { email: actorEmail, userId: null, authMode: 'email' }).ok
    )
      return res.status(403).json({ error: 'Verified invitation worker required' });
    try {
      const input = validateInvitationRuntimeInput(
        req.decryptedBody ?? req.body,
        options.localDeviceId()
      );
      const deps = options.dependencies();
      const conversation =
        input.action === 'prepare'
          ? await prepareInvitationConversation(input, actorEmail, deps)
          : await readInvitationConversation(input, deps);
      return res.json({ conversation });
    } catch (error) {
      return res.status(error instanceof InvitationRuntimeError ? error.status : 503).json({
        error:
          error instanceof InvitationRuntimeError
            ? error.message
            : 'Invitation conversation unavailable',
      });
    }
  };
}

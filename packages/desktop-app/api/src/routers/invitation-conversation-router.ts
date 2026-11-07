import { container } from 'tsyringe';
import { EmployeeManagementService } from '../services/agent/employee-management-service';
import type { Request, Response } from 'express';
import { verifyRemoteWorkerIdentity } from '../utils/remote-worker-identity';
import {
  validateInvitationRuntimeInput,
  readInvitationConversation,
  prepareInvitationConversation,
  InvitationRuntimeError,
  deliverInvitationConversation,
} from '../services/chat/invitation-conversation-runtime';
import type { InvitationRuntimeInput } from '../services/chat/invitation-conversation-runtime';
import type { InvitationDeliveryResult } from '../services/chat/invitation-email-sender';
type Dependencies = Parameters<typeof prepareInvitationConversation>[2];
/** Mounted after consolidated remoteAccessSecurity. A signed body is additionally required for this private surface. */
export function invitationConversationHandler(options: {
  localDeviceId: () => string;
  dependencies: () => Dependencies;
  sendInvitation?: (
    input: InvitationRuntimeInput,
    deps: Dependencies
  ) => Promise<InvitationDeliveryResult>;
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
      const installed = await container.resolve(EmployeeManagementService).getInstalledEmployeeScope(options.localDeviceId());
      if (!installed) throw new InvitationRuntimeError('Installed invitation employee required', 403);
      const input = validateInvitationRuntimeInput(
        req.decryptedBody ?? req.body,
        options.localDeviceId(),
        installed.employeeId
      );
      const deps = options.dependencies();
      if (input.action === 'deliver') {
        if (!options.sendInvitation)
          throw new InvitationRuntimeError('Invitation sender unavailable');
        const delivery = await deliverInvitationConversation(input, deps, () =>
          options.sendInvitation!(input, deps)
        );
        return res.json({ delivery });
      }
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

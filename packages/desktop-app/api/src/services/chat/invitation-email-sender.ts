import { checkTeamEmailAccess } from '../auth/team-email-access';
import type { FileStorageManager } from '../core/file-storage-manager';
import type { InvitationRuntimeInput } from './invitation-conversation-runtime';
import { invitationTeam } from './invitation-conversation-runtime';
import { buildLegacyTeamWelcomeEmail } from '../../../../../public-api/src/worker/team-welcome-email';
import { UserOAuthRouter } from '../../routers/user-oauth-router';
import type { components } from '../../../../../types/src/generated/invitation-runtime-api';

export type InvitationDeliveryResult = components['schemas']['InvitationDeliveryResult'];
type SenderDependencies = {
  accepted: (email: string) => Promise<boolean>;
  tokens: () => Promise<Array<{ email: string; accessToken: string }>>;
  fetch: typeof fetch;
};
/** Tokens stay on the assigned mailbox's owning device; callers cannot select a sender. */
export async function sendInvitationEmail(
  input: InvitationRuntimeInput,
  storage: FileStorageManager,
  dependencies?: SenderDependencies
): Promise<InvitationDeliveryResult> {
  const team = invitationTeam(input);
  if (!team?.managerMailboxEmail)
    return { delivery: 'failed', error: 'The team manager has no assigned sender mailbox.' };
  const message = buildLegacyTeamWelcomeEmail(
    team,
    {
      email: input.recipientEmail,
      invitedBy: input.inviterEmail,
      inviterName: input.inviterName,
    },
    input.environment
  );
  if (message.text !== input.welcome)
    return { delivery: 'failed', error: 'Canonical invitation welcome required.' };
  const deps = dependencies ?? {
    fetch,
    accepted: email => checkTeamEmailAccess(storage, email),
    tokens: async () => {
      const result = await UserOAuthRouter.getGoogleAccessTokensForScopes(storage, [
        'https://www.googleapis.com/auth/gmail.send',
        'https://www.googleapis.com/auth/gmail.readonly',
      ]);
      return result.ok ? result.tokens : [];
    },
  };
  // Mailbox delivery is supplementary: possession of an invite must never authorize device work.
  try {
    if (!(await deps.accepted(input.recipientEmail)))
      return { delivery: 'failed', error: 'Accept the public team invitation before employee email is enabled.' };
  } catch {
    return { delivery: 'failed', error: 'Could not verify accepted team membership. No email was sent.' };
  }
  let token: string;
  try {
    const selected = (await deps.tokens()).find(
      entry => entry.email.trim().toLowerCase() === team.managerMailboxEmail!.toLowerCase()
    );
    if (!selected)
      return {
        delivery: 'failed',
        error: 'Connect the assigned manager mailbox with Gmail sending on its owning device.',
      };
    token = selected.accessToken;
    const aliases = await deps.fetch(
      'https://gmail.googleapis.com/gmail/v1/users/me/settings/sendAs',
      {
        headers: { Authorization: 'Bearer ' + token },
        signal: AbortSignal.timeout(30000),
      }
    );
    if (!aliases.ok)
      return {
        delivery: 'failed',
        error: 'Could not verify the manager sender address. No email was sent.',
      };
    const result = (await aliases.json()) as {
      sendAs?: Array<{ sendAsEmail?: string; verificationStatus?: string }>;
    };
    if (
      !result.sendAs?.some(
        alias =>
          alias.sendAsEmail?.toLowerCase() === team.managerEmail.toLowerCase() &&
          alias.verificationStatus === 'accepted'
      )
    )
      return {
        delivery: 'failed',
        error:
          'Verify ' + team.managerEmail + ' as a Gmail send-as address on the assigned mailbox.',
      };
  } catch {
    return {
      delivery: 'failed',
      error: 'The assigned manager Gmail connection is unavailable. No email was sent.',
    };
  }
  // After dispatch, a lost response or server failure is uncertain, never safely retryable.
  try {
    const response = await postGmailMessage(token, message.raw, 30_000, deps.fetch);
    if (!response.ok)
      return {
        delivery: response.status >= 500 ? 'uncertain' : 'failed',
        error: 'Gmail invitation send returned HTTP ' + response.status + '.',
      };
    const receipt = (await response.json()) as { id?: string };
    if (!receipt.id)
      return { delivery: 'uncertain', error: 'Gmail invitation delivery receipt is incomplete.' };
    return {
      delivery: 'sent',
      messageId: receipt.id,
      fromEmail: team.managerEmail,
      replyToEmail: team.managerEmail,
    };
  } catch {
    return {
      delivery: 'uncertain',
      error: 'Gmail invitation delivery response was interrupted; check delivery before retrying.',
    };
  }
}

/** Send an already-authorized MIME message through the current Gmail account. */
export function postGmailMessage(
  accessToken: string,
  mime: string,
  timeoutMs: number,
  request: typeof fetch = fetch
): Promise<Response> {
  return request('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
    method: 'POST',
    redirect: 'error',
    headers: { Authorization: 'Bearer ' + accessToken, 'Content-Type': 'application/json' },
    body: JSON.stringify({ raw: Buffer.from(mime, 'utf8').toString('base64url') }),
    signal: AbortSignal.timeout(timeoutMs),
  });
}

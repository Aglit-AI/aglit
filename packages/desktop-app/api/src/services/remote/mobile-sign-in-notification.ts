import { createHash } from 'crypto';
import type { PushNotificationPayload, RemoteSessionSummary } from '@aglit-ai/types';
import { resolveSignInDeviceLabel } from './sign-in-device-label';
import type { SignInRequester } from './trusted-notification-recipient';

/** Subscribe once per runtime. The push service encrypts only to mobile keys
 * enrolled through an existing verified session on this destination computer.
 *
 * Sign-in approval is team-wide: a sign-in request goes to every computer on the
 * team, and each computer alerts both the person signing in and its own owner, so
 * anyone on the team with a verified phone can approve and share the code. Each
 * recipient is a separate delivery; a refused one never blocks the others. */
export function subscribeMobileSignInNotifications(
  sessions: { subscribe(listener: (summary: RemoteSessionSummary) => void): () => void },
  send: (payload: PushNotificationPayload, sensitive: Record<string, unknown>,
    options: { recipientEmails: string[]; shouldDeliver(): boolean; excludeRequester: SignInRequester }) => Promise<unknown>,
  resolveOwnerEmail: () => Promise<string | undefined> = async () => undefined
): () => void {
  const sent = new Set<string>();
  let pending = new Set<string>();
  return sessions.subscribe(summary => {
    const challenges = summary.challenges.filter(challenge => challenge.status === 'pending' &&
      challenge.code && Date.parse(challenge.expiresAt) > Date.now());
    pending = new Set(challenges.map(challenge => challenge.challengeId));
    for (const id of sent) if (!pending.has(id)) sent.delete(id);
    for (const challenge of challenges) {
      if (sent.has(challenge.challengeId)) continue;
      sent.add(challenge.challengeId);
      // Stored challenges keep the requesting client's instance ID; the public type omits it.
      const clientInstanceId = (challenge as { clientInstanceId?: unknown }).clientInstanceId;
      const requesterClientId = typeof clientInstanceId === 'string' && clientInstanceId.trim()
        ? clientInstanceId.trim() : null;
      const label = resolveSignInDeviceLabel(challenge);
      const deviceLabel = label ? Array.from(label).slice(0, 96).join('') : null;
      // Approximate place, only in the encrypted body, like the desktop prompt.
      const tailnetDevice = challenge.location?.tailnetDevice?.name;
      const near = [challenge.location?.city, challenge.location?.regionCode || challenge.location?.region]
        .filter(Boolean).join(', ') || challenge.location?.country || '';
      const location = tailnetDevice ? ` on ${tailnetDevice}` : near ? ` near ${near}` : '';
      // Keep the code out of banner text, routing metadata and notification logs.
      const deliver = (recipient: string) => send({
        type: 'sign_in_requested', title: 'Approve sign-in',
        body: 'Open Aglit to review a sign-in request and reveal its security code.',
        data: { preferenceCategory: 'approvals' },
      }, {
        title: 'Approve sign-in',
        body: deviceLabel
          ? `${deviceLabel}${location} is trying to sign in as ${challenge.userEmail}. Open Aglit to review the request.`
          : `There’s a sign-in request${location} for ${challenge.userEmail}. Open Aglit to review the request.`,
        signInChallenge: {
          challengeId: challenge.challengeId, userEmail: challenge.userEmail,
          deviceLabel: deviceLabel ?? 'New device',
          code: challenge.code, expiresAt: challenge.expiresAt,
          // Lets a phone recognize its own request without learning the raw client ID.
          ...(requesterClientId
            ? { requesterClientHash: createHash('sha256').update(requesterClientId).digest('hex') } : {}),
        },
      }, {
        recipientEmails: [recipient],
        // The requesting device must not receive its own code.
        excludeRequester: {
          deviceFingerprint: challenge.deviceFingerprint, clientInstanceId: requesterClientId,
          ipAddress: challenge.ipAddress, tailnetAddress: challenge.location?.tailnetAddress,
        },
        shouldDeliver: () => pending.has(challenge.challengeId) &&
          Date.parse(challenge.expiresAt) > Date.now(),
      }).catch(error => {
        // The desktop approval remains available when mobile delivery is offline.
        console.warn('[MobileSignIn] Notification delivery unavailable', {
          recipient: recipient === challenge.userEmail ? 'requester' : 'computer-owner',
          reason: error instanceof Error ? error.message : String(error),
        });
      });
      const requester = challenge.userEmail.trim().toLowerCase();
      void deliver(challenge.userEmail);
      void resolveOwnerEmail().catch(() => undefined).then(owner => {
        const approver = owner?.trim().toLowerCase();
        if (approver && approver !== requester) void deliver(approver);
      });
    }
  });
}

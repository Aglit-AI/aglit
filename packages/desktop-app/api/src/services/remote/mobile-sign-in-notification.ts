import type { PushNotificationPayload, RemoteSessionSummary } from '@aglit-ai/types';
import { resolveSignInDeviceLabel } from './sign-in-device-label';

/** Subscribe once per runtime. The push service encrypts only to mobile keys
 * enrolled through an existing verified session on this destination computer. */
export function subscribeMobileSignInNotifications(
  sessions: { subscribe(listener: (summary: RemoteSessionSummary) => void): () => void },
  send: (payload: PushNotificationPayload, sensitive: Record<string, unknown>,
    options: { recipientEmails: string[]; shouldDeliver(): boolean; excludeDeviceFingerprint?: string }) => Promise<unknown>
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
      const label = resolveSignInDeviceLabel(challenge);
      const deviceLabel = label ? Array.from(label).slice(0, 96).join('') : null;
      // Approximate place, only in the encrypted body, like the desktop prompt.
      const tailnetDevice = challenge.location?.tailnetDevice?.name;
      const near = [challenge.location?.city, challenge.location?.regionCode || challenge.location?.region]
        .filter(Boolean).join(', ') || challenge.location?.country || '';
      const location = tailnetDevice ? ` on ${tailnetDevice}` : near ? ` near ${near}` : '';
      // Keep the code out of banner text, routing metadata and notification logs.
      void send({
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
        },
      }, {
        recipientEmails: [challenge.userEmail],
        // The requesting device must not receive its own code.
        excludeDeviceFingerprint: challenge.deviceFingerprint,
        shouldDeliver: () => pending.has(challenge.challengeId) &&
          Date.parse(challenge.expiresAt) > Date.now(),
      }).catch(() => {
        // The desktop approval remains available when mobile delivery is offline.
        console.warn('[MobileSignIn] Notification delivery unavailable');
      });
    }
  });
}

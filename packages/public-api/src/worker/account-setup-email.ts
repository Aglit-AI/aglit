/**
 * One email to a newly created account that has no computer yet.
 *
 * A new account lands on an empty Console, often on a phone, and nothing it has
 * reached so far can run the installer. This puts the setup link in the inbox of
 * the computer that can. Sent once, at account creation only; never a reminder.
 */
import { renderAglitTaskEmail, markdownToAglitEmailText } from '@aglit-ai/types/task-email-template';
import { sendServerFunnelEvent, type GoogleAnalyticsEventsEnv, type SignUpTraffic } from '../core/google-analytics-events';
import {
  getGmailSendFromEmail,
  hasGmailSendCredentials,
  sendGmailRawMessage,
  type GmailSendEnv,
} from './gmail-send-service';

type AccountSetupEmailEnv = GmailSendEnv & GoogleAnalyticsEventsEnv & { DOMAIN_NAME?: string };

interface AccountSetupEmailContext {
  env: AccountSetupEmailEnv;
  executionCtx?: { waitUntil(promise: Promise<unknown>): void };
}

const SUBJECT = 'Connect your first computer to Aglit';
const base64 = (value: string) => {
  const bytes = new TextEncoder().encode(value);
  let result = '';
  for (const byte of bytes) result += String.fromCharCode(byte);
  return btoa(result);
};

// Addresses that cannot receive mail: reserved test domains and accounts that have
// no mailbox behind them (X sign-ins are stored under users.x.aglit.local).
const undeliverable = (email: string) => /@(?:[^@]*\.)?(?:invalid|local|localhost|test|example)$/i.test(email) ||
  /@example\.(?:com|org|net)$/i.test(email);

export function buildAccountSetupEmail(env: AccountSetupEmailEnv, to: string, senderEmail: string) {
  const home = `https://${env.DOMAIN_NAME?.trim() || 'aglit.ai'}`;
  const setupUrl = `${home}/download/`;
  const markdown = [
    'Your account is ready. Aglit runs your AI on your own Mac or Windows PC, so the next step is to connect one.',
    '**1.** Open this email on the computer you want your AI to use.',
    '**2.** Select **Set up my computer** and run the installer it shows.',
    '**3.** Choose **Sign in to Aglit**, sign in with this email address and say yes to Anywhere Access.',
    'Your computer then opens in the Console and in the Aglit phone app. Setup takes about five minutes.',
  ].join('\n\n');
  const options = {
    kind: 'invitation' as const,
    agentName: 'Aglit',
    subject: SUBJECT,
    headline: SUBJECT,
    auditUrl: setupUrl,
    auditLabel: 'Set up my computer',
    allowReplies: false,
  };
  const html = renderAglitTaskEmail(markdown, options);
  const text = `${markdownToAglitEmailText(markdown)}\n\nSet up my computer: ${setupUrl}\n\n` +
    'You are receiving this once because you created an Aglit account. This mailbox does not accept replies.';
  const boundary = `aglit-setup-${crypto.randomUUID()}`;
  const raw = [
    `From: =?UTF-8?B?${base64('Aglit')}?= <${senderEmail}>`,
    `To: ${to}`,
    `Subject: =?UTF-8?B?${base64(SUBJECT)}?=`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    '',
    `--${boundary}`,
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    base64(text),
    `--${boundary}`,
    'Content-Type: text/html; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    base64(html),
    `--${boundary}--`,
    '',
  ].join('\r\n');
  return { html, text, raw, subject: SUBJECT, setupUrl };
}

/**
 * Sends after the response, so a slow or failed send never delays or fails sign-up.
 * Skipped when the account was created from a computer: that person is already in setup.
 */
export function sendAccountSetupEmail(c: AccountSetupEmailContext, to: string, options: { onComputer: boolean; traffic: SignUpTraffic }): void {
  const env = c.env ?? {};
  const email = to.trim();
  const skip = options.onComputer ? 'created_on_computer'
    : !email || /[\r\n<>\s]/.test(email) || undeliverable(email) ? 'undeliverable_address'
    : !hasGmailSendCredentials(env) || !getGmailSendFromEmail(env, '') ? 'sender_not_configured'
    : null;
  if (skip) {
    if (skip !== 'created_on_computer') console.warn('[AccountSetupEmail] Not sent', { reason: skip });
    sendServerFunnelEvent(c, 'setup_email', { status: 'skipped', reason: skip, signup_traffic: options.traffic });
    return;
  }
  const send = (async () => {
    try {
      const senderEmail = getGmailSendFromEmail(env, '');
      await sendGmailRawMessage(env, buildAccountSetupEmail(env, email, senderEmail).raw);
      sendServerFunnelEvent(c, 'setup_email', { status: 'sent', signup_traffic: options.traffic });
    } catch (error) {
      console.warn('[AccountSetupEmail] Send failed', {
        operation: 'send account setup email',
        reason: error instanceof Error ? error.message : String(error),
      });
      sendServerFunnelEvent(c, 'setup_email', { status: 'failed', signup_traffic: options.traffic });
    }
  })();
  let ctx: AccountSetupEmailContext['executionCtx'];
  try { ctx = c.executionCtx; } catch { ctx = undefined; } // Hono throws when no execution context exists.
  if (ctx) ctx.waitUntil(send);
  else void send;
}

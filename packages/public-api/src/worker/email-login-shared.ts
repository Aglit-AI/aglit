import type { KVNamespace } from '@cloudflare/workers-types';

const EMAIL_LOGIN_FROM = 'no-reply@aglit.ai';
const EMAIL_LOGIN_SUBJECT = 'Your Aglit AI sign in code';
const EMAIL_LOGIN_CODE_TTL_SECONDS = 24 * 60 * 60;
const EMAIL_LOGIN_CHALLENGE_MAX_ATTEMPTS = 3;
const EMAIL_LOGIN_REQUEST_WINDOW_SECONDS = 5 * 60;
const EMAIL_LOGIN_MAX_REQUESTS_PER_EMAIL_WINDOW = 5;
const EMAIL_LOGIN_MAX_REQUESTS_PER_IP_WINDOW = 20;
const EMAIL_LOGIN_VERIFY_WINDOW_SECONDS = 5 * 60;
const EMAIL_LOGIN_MAX_VERIFY_ATTEMPTS_PER_IP_WINDOW = 30;
const EMAIL_LOGIN_CHALLENGE_PREFIX = 'email-login:challenge:';
const EMAIL_LOGIN_RATE_PREFIX = 'email-login:rate:';
const EMAIL_LOGIN_ADDRESS_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const EMAIL_LOGIN_CODE_RE = /^\d{6}$/;

type EmailLoginChallengeRecord = {
  email: string;
  code?: string;
  codeHash?: string;
  createdAt: number;
  expiresAt: number;
  attempts: number;
};

export type EmailLoginEnv = {
  USER_SESSIONS: KVNamespace;
  GOOGLE_CLIENT_ID: string;
  GOOGLE_CLIENT_SECRET: string;
  GOOGLE_OAUTH_REFRESH_TOKEN?: string;
  GOOGLE_OAUTH_FROM_EMAIL?: string;
  GOOGLE_GMAIL_SEND_CLIENT_ID?: string;
  GOOGLE_GMAIL_SEND_CLIENT_SECRET?: string;
  GOOGLE_GMAIL_SEND_REFRESH_TOKEN?: string;
  GOOGLE_GMAIL_SEND_FROM_EMAIL?: string;
  AGLIT_EMAIL_LOGIN_SIGNING_KEY?: string;
  ENVIRONMENT?: string;
};

export type EmailLoginSendOptions = {
  refreshTokenOverride?: string | null;
  fromAddressOverride?: string | null;
};

type EmailLoginDeliveryResult =
  | { delivery: 'gmail' }
  | { delivery: 'dev-fallback'; debugCode: string };

export class EmailLoginError extends Error {
  status: number;
  body: Record<string, unknown>;

  constructor(status: number, body: Record<string, unknown>) {
    const message =
      typeof body.message === 'string' && body.message.trim().length > 0
        ? body.message
        : 'Email login error';
    super(message);
    this.status = status;
    this.body = body;
  }
}

export const normalizeEmailAddress = (value: unknown): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const normalized = value.trim().toLowerCase();
  if (!normalized || !EMAIL_LOGIN_ADDRESS_RE.test(normalized)) {
    return null;
  }
  return normalized;
};

export const isValidEmailLoginCode = (value: string): boolean => EMAIL_LOGIN_CODE_RE.test(value);

const challengeKeyForEmail = (email: string): string => `${EMAIL_LOGIN_CHALLENGE_PREFIX}${email}`;

const rateLimitKey = (
  scope: 'request_ip' | 'request_email' | 'verify_ip',
  identifier: string,
  windowSeconds: number
): string => {
  const bucket = Math.floor(Date.now() / (windowSeconds * 1000));
  return `${EMAIL_LOGIN_RATE_PREFIX}${scope}:${identifier}:${bucket}`;
};

const incrementRateLimit = async (
  kv: KVNamespace,
  key: string,
  ttlSeconds: number
): Promise<number> => {
  const currentRaw = await kv.get(key, 'text');
  const current = Number.parseInt(currentRaw || '0', 10);
  const next = Number.isFinite(current) && current >= 0 ? current + 1 : 1;
  await kv.put(key, String(next), { expirationTtl: Math.max(1, ttlSeconds * 2) });
  return next;
};

const generateEmailLoginCode = (): string => {
  const random = crypto.getRandomValues(new Uint32Array(1))[0] % 1_000_000;
  return String(random).padStart(6, '0');
};

const hashEmailLoginCode = async (secret: string, email: string, code: string): Promise<string> => {
  const encoder = new TextEncoder();
  const payload = encoder.encode(`${secret}:${email}:${code}`);
  const digest = await crypto.subtle.digest('SHA-256', payload);
  const bytes = new Uint8Array(digest);
  return Array.from(bytes)
    .map(byte => byte.toString(16).padStart(2, '0'))
    .join('');
};

const timingSafeEqualHex = (left: string, right: string): boolean => {
  if (left.length !== right.length) {
    return false;
  }
  let mismatch = 0;
  for (let index = 0; index < left.length; index += 1) {
    mismatch |= left.charCodeAt(index) ^ right.charCodeAt(index);
  }
  return mismatch === 0;
};

const sanitizeHeaderValue = (value: string): string =>
  value.replace(/\r/g, ' ').replace(/\n/g, ' ').trim();

const escapeHtmlText = (value: string): string =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

const buildMimeMessage = (payload: {
  from: string;
  to: string;
  subject: string;
  text: string;
  html: string;
}): string => {
  const boundary = `aglit_alt_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
  const headers = [
    `From: ${sanitizeHeaderValue(payload.from)}`,
    `To: ${sanitizeHeaderValue(payload.to)}`,
    `Subject: ${sanitizeHeaderValue(payload.subject)}`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    '',
  ];

  const parts = [
    `--${boundary}`,
    'Content-Type: text/plain; charset="UTF-8"',
    'Content-Transfer-Encoding: 7bit',
    '',
    payload.text,
    `--${boundary}`,
    'Content-Type: text/html; charset="UTF-8"',
    'Content-Transfer-Encoding: 7bit',
    '',
    payload.html,
    `--${boundary}--`,
    '',
  ];

  return [...headers, ...parts].join('\r\n');
};

const buildEmailLoginCodeContent = (code: string): { text: string; html: string } => {
  const safeCode = escapeHtmlText(code.trim());
  return {
    text: `Aglit AI sign in code: ${code.trim()}\n\nThis code expires in 5 minutes.\nIf you did not request this, you can ignore this email.`,
    html: `<!doctype html>
<html>
  <body style="margin:0;padding:0;background:#f5f7fb;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#0f172a;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="padding:24px 12px;">
      <tr>
        <td align="center">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;background:#ffffff;border:1px solid #e5e7eb;border-radius:14px;padding:28px;">
            <tr><td align="center" style="font-size:22px;line-height:28px;font-weight:600;padding-bottom:8px;">Your sign in code</td></tr>
            <tr><td align="center" style="font-size:14px;line-height:20px;color:#475569;padding-bottom:14px;">Enter this code to continue signing in.</td></tr>
            <tr><td align="center" style="padding:8px 0 18px 0;"><div style="display:inline-block;padding:12px 16px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;font-size:30px;line-height:34px;letter-spacing:0.24em;font-weight:700;color:#0f172a;">${safeCode}</div></td></tr>
            <tr><td align="center" style="font-size:13px;line-height:20px;color:#64748b;">Expires in 5 minutes. Do not share this code.</td></tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`,
  };
};

const sendEmailLoginCode = async (
  env: EmailLoginEnv,
  to: string,
  code: string,
  options: EmailLoginSendOptions = {}
): Promise<EmailLoginDeliveryResult> => {
  const clientId = env.GOOGLE_GMAIL_SEND_CLIENT_ID?.trim() || env.GOOGLE_CLIENT_ID;
  const clientSecret = env.GOOGLE_GMAIL_SEND_CLIENT_SECRET?.trim() || env.GOOGLE_CLIENT_SECRET;
  const refreshToken =
    options.refreshTokenOverride?.trim() ||
    env.GOOGLE_GMAIL_SEND_REFRESH_TOKEN?.trim() ||
    env.GOOGLE_OAUTH_REFRESH_TOKEN?.trim();
  if (!refreshToken) {
    throw new Error('Google OAuth refresh token is not configured.');
  }

  const content = buildEmailLoginCodeContent(code);
  const fromAddress =
    options.fromAddressOverride?.trim() ||
    env.GOOGLE_GMAIL_SEND_FROM_EMAIL?.trim() ||
    env.GOOGLE_OAUTH_FROM_EMAIL?.trim() ||
    EMAIL_LOGIN_FROM;
  const raw = buildMimeMessage({
    from: fromAddress,
    to,
    subject: EMAIL_LOGIN_SUBJECT,
    text: content.text,
    html: content.html,
  });

  const tokenBody = new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
    refresh_token: refreshToken,
    grant_type: 'refresh_token',
  });

  const tokenResponse = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: tokenBody.toString(),
  });
  if (!tokenResponse.ok) {
    const tokenError = await tokenResponse.text().catch(() => '');
    throw new Error('Failed to refresh Gmail access token.');
  }
  const tokenPayload = (await tokenResponse.json()) as { access_token?: string };
  if (!tokenPayload.access_token) {
    throw new Error('Gmail access token response was missing access_token.');
  }

  const rawBase64 = btoa(unescape(encodeURIComponent(raw)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');

  const sendResponse = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${tokenPayload.access_token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ raw: rawBase64 }),
  });
  if (!sendResponse.ok) {
    const text = await sendResponse.text().catch(() => '');
    throw new Error(text || 'Failed to send email login code.');
  }

  return { delivery: 'gmail' };
};

const getSigningSecret = (env: EmailLoginEnv): string => {
  const signingSecret = env.AGLIT_EMAIL_LOGIN_SIGNING_KEY?.trim();
  if (!signingSecret) {
    throw new Error('AGLIT_EMAIL_LOGIN_SIGNING_KEY is not configured');
  }
  return signingSecret;
};

export const requestEmailLoginChallengeCode = async (
  env: EmailLoginEnv,
  email: string,
  clientIp: string,
  options: EmailLoginSendOptions = {}
): Promise<{
  success: true;
  codeSent: true;
  expiresInSeconds: number;
  delivery: 'gmail' | 'dev-fallback';
  debugCode?: string;
}> => {
  const normalizedEmail = normalizeEmailAddress(email);
  if (!normalizedEmail) {
    throw new EmailLoginError(400, {
      error: 'Bad Request',
      message: 'A valid email is required.',
    });
  }

  const signingSecret = getSigningSecret(env);
  const requestIpCount = await incrementRateLimit(
    env.USER_SESSIONS,
    rateLimitKey('request_ip', clientIp, EMAIL_LOGIN_REQUEST_WINDOW_SECONDS),
    EMAIL_LOGIN_REQUEST_WINDOW_SECONDS
  );
  if (requestIpCount > EMAIL_LOGIN_MAX_REQUESTS_PER_IP_WINDOW) {
    throw new EmailLoginError(429, {
      error: 'Too Many Requests',
      message: 'Too many code requests. Please wait before trying again.',
      retryAfterSeconds: EMAIL_LOGIN_REQUEST_WINDOW_SECONDS,
    });
  }

  const requestEmailCount = await incrementRateLimit(
    env.USER_SESSIONS,
    rateLimitKey('request_email', normalizedEmail, EMAIL_LOGIN_REQUEST_WINDOW_SECONDS),
    EMAIL_LOGIN_REQUEST_WINDOW_SECONDS
  );
  if (requestEmailCount > EMAIL_LOGIN_MAX_REQUESTS_PER_EMAIL_WINDOW) {
    throw new EmailLoginError(429, {
      error: 'Too Many Requests',
      message: 'Too many code requests for this email. Please wait before trying again.',
      retryAfterSeconds: EMAIL_LOGIN_REQUEST_WINDOW_SECONDS,
    });
  }

  const code = generateEmailLoginCode();
  const now = Date.now();
  const expiresAt = now + EMAIL_LOGIN_CODE_TTL_SECONDS * 1000;
  const challenge: EmailLoginChallengeRecord = {
    email: normalizedEmail,
    codeHash: await hashEmailLoginCode(signingSecret, normalizedEmail, code),
    createdAt: now,
    expiresAt,
    attempts: 0,
  };

  await env.USER_SESSIONS.put(challengeKeyForEmail(normalizedEmail), JSON.stringify(challenge), {
    expirationTtl: EMAIL_LOGIN_CODE_TTL_SECONDS + 60,
  });

  try {
    const deliveryResult = await sendEmailLoginCode(env, normalizedEmail, code, options);
    return {
      success: true,
      codeSent: true,
      expiresInSeconds: EMAIL_LOGIN_CODE_TTL_SECONDS,
      delivery: deliveryResult.delivery,
      ...(deliveryResult.delivery === 'dev-fallback'
        ? { debugCode: deliveryResult.debugCode }
        : {}),
    };
  } catch (error) {
    await env.USER_SESSIONS.delete(challengeKeyForEmail(normalizedEmail));
    throw error;
  }
};

export const verifyEmailLoginChallengeCode = async (
  env: EmailLoginEnv,
  email: string,
  code: string,
  clientIp: string
): Promise<void> => {
  const normalizedEmail = normalizeEmailAddress(email);
  const normalizedCode = typeof code === 'string' ? code.trim() : '';

  if (!normalizedEmail) {
    throw new EmailLoginError(400, {
      error: 'Bad Request',
      message: 'A valid email is required.',
    });
  }
  if (!EMAIL_LOGIN_CODE_RE.test(normalizedCode)) {
    throw new EmailLoginError(400, {
      error: 'Bad Request',
      message: 'A valid 6-digit code is required.',
    });
  }

  const signingSecret = getSigningSecret(env);
  const verifyIpCount = await incrementRateLimit(
    env.USER_SESSIONS,
    rateLimitKey('verify_ip', clientIp, EMAIL_LOGIN_VERIFY_WINDOW_SECONDS),
    EMAIL_LOGIN_VERIFY_WINDOW_SECONDS
  );
  if (verifyIpCount > EMAIL_LOGIN_MAX_VERIFY_ATTEMPTS_PER_IP_WINDOW) {
    throw new EmailLoginError(429, {
      error: 'Too Many Requests',
      message: 'Too many verification attempts. Please wait before trying again.',
      retryAfterSeconds: EMAIL_LOGIN_VERIFY_WINDOW_SECONDS,
    });
  }

  const challengeKey = challengeKeyForEmail(normalizedEmail);
  const challengeRaw = await env.USER_SESSIONS.get(challengeKey, 'text');
  if (!challengeRaw) {
    throw new EmailLoginError(401, {
      error: 'Unauthorized',
      message: 'Invalid or expired verification code.',
    });
  }

  let challenge: EmailLoginChallengeRecord;
  try {
    challenge = JSON.parse(challengeRaw) as EmailLoginChallengeRecord;
  } catch {
    await env.USER_SESSIONS.delete(challengeKey);
    throw new EmailLoginError(401, {
      error: 'Unauthorized',
      message: 'Invalid or expired verification code.',
    });
  }

  const now = Date.now();
  if (challenge.expiresAt <= now) {
    await env.USER_SESSIONS.delete(challengeKey);
    throw new EmailLoginError(401, {
      error: 'Unauthorized',
      message: 'Invalid or expired verification code.',
    });
  }

  const storedCode = typeof challenge.code === 'string' ? challenge.code.trim() : '';
  const matches =
    storedCode.length > 0
      ? timingSafeEqualHex(storedCode, normalizedCode)
      : typeof challenge.codeHash === 'string' && challenge.codeHash.trim().length > 0
        ? timingSafeEqualHex(
            await hashEmailLoginCode(signingSecret, normalizedEmail, normalizedCode),
            challenge.codeHash.trim()
          )
        : false;
  if (!matches) {
    challenge.attempts = Number.isFinite(challenge.attempts) ? challenge.attempts + 1 : 1;
    if (challenge.attempts >= EMAIL_LOGIN_CHALLENGE_MAX_ATTEMPTS) {
      await env.USER_SESSIONS.delete(challengeKey);
    } else {
      const remainingTtlSeconds = Math.max(1, Math.floor((challenge.expiresAt - now) / 1000));
      await env.USER_SESSIONS.put(challengeKey, JSON.stringify(challenge), {
        expirationTtl: remainingTtlSeconds,
      });
    }
    throw new EmailLoginError(401, {
      error: 'Unauthorized',
      message: 'Invalid or expired verification code.',
    });
  }

  await env.USER_SESSIONS.delete(challengeKey);
};

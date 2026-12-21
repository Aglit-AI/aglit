export type GmailSendEnv = {
  ENVIRONMENT?: string;
  /** Explicit loopback-only development transport; credentials stay in the remote preview. */
  AGLIT_DEV_GMAIL_SEND_URL?: string;
  AGLIT_DEV_GMAIL_SEND_TOKEN?: string;
  GOOGLE_GMAIL_SEND_FROM_EMAIL?: string;
  GOOGLE_GMAIL_SEND_SERVICE_ACCOUNT_JSON?: string;
  GOOGLE_GMAIL_SEND_SERVICE_ACCOUNT_CLIENT_EMAIL?: string;
  GOOGLE_GMAIL_SEND_SERVICE_ACCOUNT_PRIVATE_KEY?: string;
  GOOGLE_GMAIL_SEND_DELEGATED_USER_EMAIL?: string;
};

export type GmailSendOptions = {
  refreshTokenOverride?: string | null;
  /** Must be an accepted Send-as address of the delegated mailbox. Never a group login. */
  fromEmail?: string;
};

export type GmailSendDelivery = 'gmail-service-account';

type GmailServiceAccount = {
  client_email: string;
  private_key: string;
  token_uri?: string;
};

const GMAIL_SEND_SCOPE = 'https://www.googleapis.com/auth/gmail.send';
const GOOGLE_TOKEN_URI = 'https://oauth2.googleapis.com/token';

const base64urlEncode = (input: string | Uint8Array): string => {
  let base64: string;
  if (typeof input === 'string') {
    base64 = btoa(input);
  } else {
    let binary = '';
    for (let index = 0; index < input.length; index += 1) {
      binary += String.fromCharCode(input[index]);
    }
    base64 = btoa(binary);
  }
  return base64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
};

const pemToPkcs8Buffer = (pemKey: string): ArrayBuffer => {
  const pemContents = pemKey
    .replace(/-{5}BEGIN PRIVATE KEY-{5}/, '')
    .replace(/-{5}END PRIVATE KEY-{5}/, '')
    .replace(/\\n/g, '\n')
    .replace(/\s/g, '');
  const binaryString = atob(pemContents);
  const bytes = new Uint8Array(binaryString.length);
  for (let index = 0; index < binaryString.length; index += 1) {
    bytes[index] = binaryString.charCodeAt(index);
  }
  return bytes.buffer;
};

const importRsaPrivateKey = (pemKey: string): Promise<CryptoKey> =>
  crypto.subtle.importKey(
    'pkcs8',
    pemToPkcs8Buffer(pemKey),
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign']
  );

const resolveGmailServiceAccount = (env: GmailSendEnv): GmailServiceAccount | null => {
  const json = env.GOOGLE_GMAIL_SEND_SERVICE_ACCOUNT_JSON?.trim();
  if (json) {
    try {
      const parsed = JSON.parse(json) as Partial<GmailServiceAccount>;
      if (parsed.client_email?.trim() && parsed.private_key?.trim()) {
        return {
          client_email: parsed.client_email.trim(),
          private_key: parsed.private_key,
          token_uri: parsed.token_uri?.trim(),
        };
      }
    } catch {
      throw new Error('GOOGLE_GMAIL_SEND_SERVICE_ACCOUNT_JSON is not valid JSON.');
    }
  }

  const clientEmail = env.GOOGLE_GMAIL_SEND_SERVICE_ACCOUNT_CLIENT_EMAIL?.trim();
  const privateKey = env.GOOGLE_GMAIL_SEND_SERVICE_ACCOUNT_PRIVATE_KEY?.trim();
  if (!clientEmail || !privateKey) {
    return null;
  }
  return { client_email: clientEmail, private_key: privateKey };
};

const generateServiceAccountJwt = async (
  serviceAccount: GmailServiceAccount,
  delegatedUserEmail: string,
  tokenUri: string,
  scopes = GMAIL_SEND_SCOPE
): Promise<string> => {
  const now = Math.floor(Date.now() / 1000);
  const header = { alg: 'RS256', typ: 'JWT' };
  const payload = {
    iss: serviceAccount.client_email,
    sub: delegatedUserEmail,
    scope: scopes,
    aud: tokenUri,
    iat: now,
    exp: now + 3600,
  };
  const signatureInput = `${base64urlEncode(JSON.stringify(header))}.${base64urlEncode(
    JSON.stringify(payload)
  )}`;
  const privateKey = await importRsaPrivateKey(serviceAccount.private_key);
  const signature = await crypto.subtle.sign(
    { name: 'RSASSA-PKCS1-v1_5' },
    privateKey,
    new TextEncoder().encode(signatureInput)
  );
  return `${signatureInput}.${base64urlEncode(new Uint8Array(signature))}`;
};

const getServiceAccountAccessToken = async (
  env: GmailSendEnv,
  verifyAlias = false
): Promise<{ accessToken: string; delegatedUserEmail: string }> => {
  const serviceAccount = resolveGmailServiceAccount(env);
  const delegatedUserEmail = env.GOOGLE_GMAIL_SEND_DELEGATED_USER_EMAIL?.trim();
  if (!serviceAccount || !delegatedUserEmail) {
    throw new Error(
      'Gmail service-account sending requires service-account credentials and GOOGLE_GMAIL_SEND_DELEGATED_USER_EMAIL.'
    );
  }

  const tokenUri = serviceAccount.token_uri || GOOGLE_TOKEN_URI;
  const assertion = await generateServiceAccountJwt(serviceAccount, delegatedUserEmail, tokenUri, verifyAlias ? `${GMAIL_SEND_SCOPE} https://www.googleapis.com/auth/gmail.settings.basic` : GMAIL_SEND_SCOPE);
  const response = await fetch(tokenUri, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion,
    }).toString(),
  });
  if (!response.ok) {
    const text = await response.text().catch(() => '');
    throw new Error(
      `Failed to mint Gmail service-account access token: ${text || response.status}`
    );
  }
  const payload = (await response.json()) as { access_token?: string };
  const accessToken = payload.access_token?.trim();
  if (!accessToken) {
    throw new Error('Gmail service-account token response was missing access_token.');
  }
  return { accessToken, delegatedUserEmail };
};

export const hasGmailSendCredentials = (env: GmailSendEnv): boolean => {
  if (env.ENVIRONMENT === 'development' && env.AGLIT_DEV_GMAIL_SEND_URL && env.AGLIT_DEV_GMAIL_SEND_TOKEN) {
    try {
      const url = new URL(env.AGLIT_DEV_GMAIL_SEND_URL);
      if (url.protocol === 'http:' && url.hostname === '127.0.0.1' && url.pathname === '/send' &&
          !url.username && !url.password && !url.search && !url.hash) return true;
    } catch { return false; }
  }
  if (!env.GOOGLE_GMAIL_SEND_DELEGATED_USER_EMAIL?.trim()) {
    return false;
  }
  if (env.GOOGLE_GMAIL_SEND_SERVICE_ACCOUNT_JSON?.trim()) {
    return true;
  }
  return Boolean(
    env.GOOGLE_GMAIL_SEND_SERVICE_ACCOUNT_CLIENT_EMAIL?.trim() &&
    env.GOOGLE_GMAIL_SEND_SERVICE_ACCOUNT_PRIVATE_KEY?.trim()
  );
};

export const getGmailSendFromEmail = (env: GmailSendEnv, fallback: string): string =>
  env.GOOGLE_GMAIL_SEND_FROM_EMAIL?.trim() ||
  env.GOOGLE_GMAIL_SEND_DELEGATED_USER_EMAIL?.trim() ||
  fallback;

export const sendGmailRawMessage = async (
  env: GmailSendEnv,
  rawMimeMessage: string,
  options: GmailSendOptions = {}
): Promise<{ delivery: GmailSendDelivery }> => {
  if (env.ENVIRONMENT === 'development' && env.AGLIT_DEV_GMAIL_SEND_URL) {
    const url = new URL(env.AGLIT_DEV_GMAIL_SEND_URL);
    if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || url.pathname !== '/send' ||
        url.username || url.password || url.search || url.hash || !env.AGLIT_DEV_GMAIL_SEND_TOKEN || options.fromEmail)
      throw new Error('Invalid development public email transport');
    let response: Response;
    try {
      response = await fetch(url, { method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(30000),
        headers: { authorization: `Bearer ${env.AGLIT_DEV_GMAIL_SEND_TOKEN}`, 'content-type': 'application/json' },
        body: JSON.stringify({ raw: rawMimeMessage }) });
    } catch (error) { console.warn('[Development email] Loopback transport unavailable', error instanceof Error ? error.message : 'Network failure'); throw new GmailSendUncertainError('Development email response was interrupted; inspect Sent before retrying.'); }
    console.info('[Development email] Transport status', response.status);
    if (!response.ok) {
      if (response.status >= 500) throw new GmailSendUncertainError('Development email outcome is uncertain; inspect Sent before retrying.');
      throw new Error('Development email transport rejected the message');
    }
    return { delivery: 'gmail-service-account' };
  }
  const serviceAccountToken = await getServiceAccountAccessToken(env, Boolean(options.fromEmail));
  if (options.fromEmail) {
    if (!/^[^\s@<>]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(options.fromEmail)) throw new Error('Invalid sender alias');
    const verification = await fetch(`https://gmail.googleapis.com/gmail/v1/users/me/settings/sendAs/${encodeURIComponent(options.fromEmail)}`, {
      headers: { authorization: `Bearer ${serviceAccountToken.accessToken}` }, signal: AbortSignal.timeout(15_000),
    });
    const alias = await verification.json().catch(() => null) as { sendAsEmail?: string; verificationStatus?: string; isPrimary?: boolean } | null;
    if (!verification.ok || alias?.sendAsEmail?.toLowerCase() !== options.fromEmail.toLowerCase() ||
      (alias.isPrimary !== true && alias.verificationStatus !== 'accepted')) throw new Error('Manager Send-as alias is not verified in the delegated Gmail mailbox. No email was sent.');
  }
  let response: Response;
  try {
    response = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${serviceAccountToken.accessToken}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ raw: base64urlEncode(new TextEncoder().encode(rawMimeMessage)) }),
    });
  } catch { throw new GmailSendUncertainError('Gmail send response was interrupted; inspect Sent before retrying.'); }
  if (!response.ok) {
    if (response.status >= 500) throw new GmailSendUncertainError('Gmail returned a server error; inspect Sent before retrying.');
    const text = await response.text().catch(() => '');
    throw new Error(`Failed to send Gmail message: ${text || response.status}`);
  }
  return { delivery: 'gmail-service-account' };
};

export class GmailSendUncertainError extends Error {}

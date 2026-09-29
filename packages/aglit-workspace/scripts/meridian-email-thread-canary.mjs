import fs from 'node:fs';
import path from 'node:path';

const repoRoot = path.resolve(new URL('../../..', import.meta.url).pathname);
const defaultOauthPath = path.join(
  process.env.HOME || '',
  'Library/Application Support/Aglit AI (Dev)/oauth.json'
);
const oauthPath = process.env.AGLIT_OAUTH_PATH || defaultOauthPath;
const outputPath =
  process.env.QA_OUTPUT_JSON ||
  path.join(
    repoRoot,
    `.deploy-state/meridian-email-thread-canary-${new Date()
      .toISOString()
      .replace(/[:.]/g, '-')}.json`
  );
const pollMs = Number(process.env.QA_POLL_MS || 30_000);
const timeoutMs = Number(process.env.QA_TIMEOUT_MS || 20 * 60_000);
const recipient = process.env.QA_TO || 'merdy@aglit.ai';
const marker =
  process.env.QA_MARKER ||
  `meridian-checkerboard-email-${new Date().toISOString().replace(/[:.]/g, '-')}`;
const subject = process.env.QA_SUBJECT || `Meridian checkerboard email canary ${marker}`;
const body =
  process.env.QA_BODY ||
  [
    `Marker: ${marker}`,
    '',
    'Can you draw an 8 by 8 checkerboard on the Meridian app?',
    'Please reply on this same email thread with proof when it is done.',
    'Include a screenshot or attachment evidence if available.',
  ].join('\n');

const loadEnvFiles = (...files) => {
  for (const file of files) {
    if (!fs.existsSync(file)) continue;
    for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const match = trimmed.match(/^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
      if (!match) continue;
      const [, key, rawValue] = match;
      if (process.env[key] !== undefined) continue;
      process.env[key] = rawValue.replace(/^['"]|['"]$/g, '');
    }
  }
};

const decodeBase64Url = value => {
  if (!value) return '';
  const normalized = String(value).replace(/-/g, '+').replace(/_/g, '/');
  return Buffer.from(normalized, 'base64').toString('utf8');
};

const encodeBase64Url = value =>
  Buffer.from(value)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');

const extractHeaders = payload => {
  const headers = {};
  for (const header of payload?.headers || []) {
    if (header?.name) {
      headers[String(header.name).toLowerCase()] = String(header.value || '');
    }
  }
  return headers;
};

const walkParts = payload => {
  if (!payload || typeof payload !== 'object') return [];
  return [payload, ...(payload.parts || []).flatMap(walkParts)];
};

const extractText = payload =>
  walkParts(payload)
    .map(part => {
      const mimeType = String(part.mimeType || '');
      const data = part.body?.data;
      if (!data || (!mimeType.startsWith('text/plain') && !mimeType.startsWith('text/html'))) {
        return '';
      }
      return decodeBase64Url(data);
    })
    .filter(Boolean)
    .join('\n');

const extractAttachments = payload =>
  walkParts(payload)
    .map(part => ({
      filename: String(part.filename || ''),
      mimeType: String(part.mimeType || ''),
      attachmentId: part.body?.attachmentId ? String(part.body.attachmentId) : '',
      size: Number(part.body?.size || 0),
    }))
    .filter(part => part.filename || part.attachmentId);

const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'));

const getOauthCandidates = oauth => {
  const sessions = Object.entries(oauth?.sessions?.userSessions || {});
  return sessions
    .map(([id, session]) => ({ id, session, tokens: session?.tokens || {} }))
    .filter(({ tokens }) => {
      const scopes = Array.isArray(tokens.scopes) ? tokens.scopes : [];
      return (
        tokens.refreshToken &&
        scopes.includes('https://www.googleapis.com/auth/gmail.send') &&
        scopes.includes('https://www.googleapis.com/auth/gmail.readonly')
      );
    })
    .sort((a, b) => String(b.tokens.expiresAt || '').localeCompare(String(a.tokens.expiresAt || '')));
};

const googleJson = async (url, token, options = {}) => {
  const response = await fetch(url, {
    ...options,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...(options.headers || {}),
    },
  });
  const text = await response.text();
  let bodyJson = null;
  try {
    bodyJson = text ? JSON.parse(text) : null;
  } catch {
    bodyJson = { raw: text };
  }
  return { ok: response.ok, status: response.status, body: bodyJson };
};

const refreshAccessToken = async refreshToken => {
  const clientId = process.env.GOOGLE_WEB_CLIENT_ID || process.env.GOOGLE_CLIENT_ID;
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET;
  if (!clientId || !clientSecret) {
    throw new Error('Missing GOOGLE_WEB_CLIENT_ID/GOOGLE_CLIENT_ID or GOOGLE_CLIENT_SECRET');
  }
  const params = new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
    refresh_token: refreshToken,
    grant_type: 'refresh_token',
  });
  const response = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: params.toString(),
  });
  const json = await response.json().catch(() => ({}));
  if (!response.ok || !json.access_token) {
    throw new Error(`Google token refresh failed: HTTP ${response.status} ${json.error || ''}`);
  }
  return json.access_token;
};

const sendEmail = async token => {
  const raw = [
    `To: ${recipient}`,
    `Subject: ${subject}`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8',
    `X-Aglit-Meridian-Canary: ${marker}`,
    '',
    body,
  ].join('\r\n');
  const result = await googleJson('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', token, {
    method: 'POST',
    body: JSON.stringify({ raw: encodeBase64Url(raw) }),
  });
  if (!result.ok) {
    throw new Error(`Gmail send failed: HTTP ${result.status} ${result.body?.error?.message || ''}`);
  }
  return result.body;
};

const readThread = async (token, threadId) => {
  const result = await googleJson(
    `https://gmail.googleapis.com/gmail/v1/users/me/threads/${encodeURIComponent(threadId)}?format=full`,
    token
  );
  if (!result.ok) {
    throw new Error(`Gmail thread read failed: HTTP ${result.status} ${result.body?.error?.message || ''}`);
  }
  return result.body;
};

const summarizeThread = thread => {
  const messages = (thread.messages || []).map(message => {
    const headers = extractHeaders(message.payload);
    return {
      id: message.id,
      threadId: message.threadId,
      from: headers.from || '',
      to: headers.to || '',
      subject: headers.subject || '',
      date: headers.date || '',
      snippet: message.snippet || '',
      text: extractText(message.payload).slice(0, 4000),
      attachments: extractAttachments(message.payload),
    };
  });
  const replies = messages.filter(message => {
    const from = message.from.toLowerCase();
    return !from.includes('allen@aglit.ai') && !from.includes('allen wang');
  });
  return {
    messageCount: messages.length,
    replyCount: replies.length,
    messages,
    latestReply: replies[replies.length - 1] || null,
  };
};

const writeOutput = payload => {
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  fs.writeFileSync(outputPath, `${JSON.stringify(payload, null, 2)}\n`);
};

loadEnvFiles(path.join(repoRoot, '.env.shared'), path.join(repoRoot, '.env.production'));

const startedAt = new Date().toISOString();
const oauth = readJson(oauthPath);
const candidates = getOauthCandidates(oauth);
if (candidates.length === 0) {
  throw new Error(`No local OAuth session in ${oauthPath} has gmail.send, gmail.readonly, and a refresh token`);
}

let token = null;
let selected = null;
const refreshFailures = [];
for (const candidate of candidates) {
  try {
    token = await refreshAccessToken(candidate.tokens.refreshToken);
    selected = candidate;
    break;
  } catch (error) {
    refreshFailures.push({
      id: candidate.id,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}
if (!token || !selected) {
  throw new Error(
    `No eligible Gmail OAuth refresh token worked. Failures: ${refreshFailures
      .map(failure => `${failure.id}: ${failure.error}`)
      .join('; ')}`
  );
}
const profile = await googleJson('https://gmail.googleapis.com/gmail/v1/users/me/profile', token);
if (!profile.ok) {
  throw new Error(`Gmail profile failed: HTTP ${profile.status} ${profile.body?.error?.message || ''}`);
}

const sent = await sendEmail(token);
const deadline = Date.now() + timeoutMs;
let lastSummary = null;
let status = 'timeout';
let replyDetectedAt = null;

while (Date.now() <= deadline) {
  const thread = await readThread(token, sent.threadId);
  lastSummary = summarizeThread(thread);
  writeOutput({
    status: lastSummary.replyCount > 0 ? 'reply_seen' : 'waiting',
    startedAt,
    updatedAt: new Date().toISOString(),
    sender: profile.body?.emailAddress,
    recipient,
    marker,
    subject,
    sentMessageId: sent.id,
    threadId: sent.threadId,
    pollMs,
    timeoutMs,
    ...lastSummary,
  });
  if (lastSummary.replyCount > 0) {
    status = 'reply_seen';
    replyDetectedAt = new Date().toISOString();
    break;
  }
  await new Promise(resolve => setTimeout(resolve, pollMs));
}

const finalPayload = {
  status,
  startedAt,
  replyDetectedAt,
  completedAt: new Date().toISOString(),
  sender: profile.body?.emailAddress,
  recipient,
  marker,
  subject,
  sentMessageId: sent.id,
  threadId: sent.threadId,
  outputPath,
  pollMs,
  timeoutMs,
  ...(lastSummary || { messageCount: 1, replyCount: 0, messages: [] }),
};
writeOutput(finalPayload);
console.log(JSON.stringify(finalPayload, null, 2));

#!/usr/bin/env node
/**
 * Chrome Native Messaging Host
 *
 * This script is invoked by Chrome to handle communication between the
 * Aglit AI Chrome extension and the desktop app. It uses stdin/stdout
 * for bidirectional communication using Chrome's native messaging protocol.
 *
 * Protocol:
 * - Messages are sent as: [4-byte length][JSON message]
 * - Length is in native byte order (little-endian on most systems)
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

function expandHomeDir(candidate) {
  if (!candidate || typeof candidate !== 'string') {
    return candidate;
  }
  if (candidate.startsWith('~/')) {
    return path.join(os.homedir(), candidate.slice(2));
  }
  return candidate;
}

function inferUserDataPathFromScript() {
  const parts = path.normalize(__dirname).split(path.sep);
  for (let i = parts.length - 1; i >= 0; i -= 1) {
    if (parts[i] === 'Aglit AI' || parts[i] === 'Aglit AI (Dev)') {
      return parts.slice(0, i + 1).join(path.sep);
    }
  }
  return null;
}

function resolveUserDataPath() {
  const override = process.env.AGLIT_USER_DATA_PATH;
  if (override) {
    return expandHomeDir(override);
  }

  const inferred = inferUserDataPathFromScript();
  if (inferred) {
    return inferred;
  }

  const isProd = process.env.NODE_ENV === 'production' || process.env.AGLIT_ENV === 'production';
  const appName = isProd ? 'Aglit AI' : 'Aglit AI (Dev)';

  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', appName);
  }

  if (process.platform === 'win32') {
    const base = process.env.APPDATA || process.env.LOCALAPPDATA || os.homedir();
    return path.join(base, appName);
  }

  return path.join(os.homedir(), '.config', appName);
}

function normalizePathForMatching(candidatePath) {
  if (!candidatePath || typeof candidatePath !== 'string') {
    return '';
  }
  return candidatePath.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}

function getNativeHostRuntimeMode(candidatePath) {
  const normalized = normalizePathForMatching(candidatePath);
  if (
    normalized.includes('aglit-smoke-canary-userdata') ||
    normalized.includes('aglit smoke canary userdata')
  ) {
    return 'smoke-canary';
  }
  if (
    normalized.includes('aglit-smoke-release-userdata') ||
    normalized.includes('aglit smoke release userdata')
  ) {
    return 'smoke-release';
  }
  if (normalized.includes('aglit ai (dev)')) {
    return 'development';
  }
  if (normalized.includes('/aglit ai') || normalized.includes('aglit ai')) {
    return 'production';
  }
  return process.env.NODE_ENV === 'development' || process.env.AGLIT_ENV === 'development'
    ? 'development'
    : 'production';
}

function getNativeHostPortRange() {
  const mode = getNativeHostRuntimeMode(userDataPath);
  if (mode === 'development') {
    return { start: 49300, end: 49304, mode };
  }
  if (mode === 'smoke-release') {
    return { start: 49311, end: 49314, mode };
  }
  if (mode === 'smoke-canary') {
    return { start: 49315, end: 49319, mode };
  }
  return { start: 49305, end: 49310, mode };
}

const userDataPath = resolveUserDataPath();
const nativeHostPortRange = getNativeHostPortRange();

// Log file for debugging (Chrome captures stdout, so we log to a file)
const logDir = path.join(userDataPath, 'logs');
const logFile = path.join(logDir, 'chrome-native-host.log');
const sharedScriptsPath = path.join(userDataPath, 'tools', 'user-scripts.json');
let portFilePath = null;
let boundPort = null;
const uploadFileTokens = new Map();
const UPLOAD_TOKEN_TTL_MS = 5 * 60 * 1000;

const MAX_LOG_FILE_BYTES = 50 * 1024 * 1024; // 50MB
const MAX_LOG_ENTRY_CHARS = 4096;
const DESKTOP_API_REQUEST_TIMEOUT_MS = 30000;
const DESKTOP_API_HEALTH_TIMEOUT_MS = 1200;

function truncateForLog(text, maxChars = MAX_LOG_ENTRY_CHARS) {
  if (typeof text !== 'string') {
    text = String(text);
  }
  if (text.length <= maxChars) {
    return text;
  }
  return `${text.slice(0, maxChars)}...[truncated ${text.length - maxChars} chars]`;
}

function sanitizeLogValue(value) {
  if (typeof value === 'string') {
    // Never log full data URLs (these can be multi-MB and cause OOM when viewing logs).
    if (value.startsWith('data:image/') || value.startsWith('data:audio/')) {
      return `[data_url len=${value.length}]`;
    }
    return truncateForLog(value);
  }
  if (Array.isArray(value)) {
    const head = value.slice(0, 50).map(sanitizeLogValue);
    return value.length > 50 ? [...head, `[...${value.length - 50} more]`] : head;
  }
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = sanitizeLogValue(v);
    }
    return out;
  }
  return value;
}

function safeJsonForLog(value) {
  try {
    return truncateForLog(JSON.stringify(sanitizeLogValue(value)));
  } catch (err) {
    return truncateForLog(`[unstringifiable: ${err?.message || String(err)}]`);
  }
}

function log(message) {
  try {
    fs.mkdirSync(logDir, { recursive: true });
    // Best-effort log rotation to avoid multi-GB files.
    try {
      if (fs.existsSync(logFile)) {
        const stat = fs.statSync(logFile);
        if (stat.size > MAX_LOG_FILE_BYTES) {
          const rotated = `${logFile}.1`;
          try {
            fs.rmSync(rotated, { force: true });
          } catch {}
          fs.renameSync(logFile, rotated);
        }
      }
    } catch {
      // ignore
    }
    const timestamp = new Date().toISOString();
    fs.appendFileSync(logFile, `[${timestamp}] ${truncateForLog(message)}\n`);
  } catch (error) {
    // Ignore logging errors
  }
}

function cleanupPortFile() {
  if (!portFilePath || boundPort === null || !fs.existsSync(portFilePath)) {
    return;
  }
  try {
    const currentPort = fs.readFileSync(portFilePath, 'utf8').trim();
    if (currentPort !== String(boundPort)) {
      return;
    }
    fs.unlinkSync(portFilePath);
  } catch (error) {
    log(`Failed to remove port file: ${error.message}`);
  }
}

function pruneUploadFileTokens() {
  const cutoff = Date.now() - UPLOAD_TOKEN_TTL_MS;
  for (const [token, entry] of uploadFileTokens.entries()) {
    if (!entry || entry.createdAt < cutoff) {
      uploadFileTokens.delete(token);
    }
  }
}

function inferMimeTypeFromPath(filePath) {
  const extension = path.extname(filePath || '').toLowerCase();
  switch (extension) {
    case '.txt':
      return 'text/plain';
    case '.json':
      return 'application/json';
    case '.csv':
      return 'text/csv';
    case '.png':
      return 'image/png';
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg';
    case '.gif':
      return 'image/gif';
    case '.webp':
      return 'image/webp';
    case '.pdf':
      return 'application/pdf';
    default:
      return 'application/octet-stream';
  }
}

function prepareUploadFiles(filePaths) {
  pruneUploadFileTokens();
  if (!boundPort) {
    return { ok: false, error: 'native_host_http_server_unavailable' };
  }
  if (!Array.isArray(filePaths) || filePaths.length === 0) {
    return { ok: false, error: 'no_files_provided' };
  }

  const files = [];
  for (const filePath of filePaths) {
    const normalizedPath = typeof filePath === 'string' ? filePath.trim() : '';
    if (!normalizedPath) {
      return { ok: false, error: 'invalid_file_path' };
    }

    let stat;
    try {
      stat = fs.statSync(normalizedPath);
    } catch {
      return { ok: false, error: `file_not_found:${normalizedPath}` };
    }
    if (!stat.isFile()) {
      return { ok: false, error: `not_a_file:${normalizedPath}` };
    }

    const token = crypto.randomBytes(16).toString('hex');
    const fileName = path.basename(normalizedPath);
    const mimeType = inferMimeTypeFromPath(normalizedPath);
    uploadFileTokens.set(token, {
      filePath: normalizedPath,
      fileName,
      mimeType,
      createdAt: Date.now(),
    });
    files.push({
      token,
      url: `http://127.0.0.1:${boundPort}/upload-file/${token}`,
      fileName,
      mimeType,
      size: stat.size,
    });
  }

  return { ok: true, files };
}

function readSharedScripts() {
  try {
    if (!fs.existsSync(sharedScriptsPath)) {
      return [];
    }
    const raw = fs.readFileSync(sharedScriptsPath, 'utf8');
    const data = JSON.parse(raw);
    return Array.isArray(data) ? data : [];
  } catch (error) {
    log(`Failed to read shared scripts: ${error.message}`);
    return [];
  }
}

function writeSharedScripts(scripts) {
  try {
    fs.mkdirSync(path.dirname(sharedScriptsPath), { recursive: true });
    fs.writeFileSync(sharedScriptsPath, JSON.stringify(scripts, null, 2));
    return true;
  } catch (error) {
    log(`Failed to write shared scripts: ${error.message}`);
    return false;
  }
}

function upsertSharedScript(scripts, script) {
  if (!script || !script.id) {
    return scripts;
  }
  const next = Array.isArray(scripts) ? [...scripts] : [];
  const index = next.findIndex(entry => entry?.id === script.id);
  if (index >= 0) {
    next[index] = { ...next[index], ...script };
  } else {
    next.push(script);
  }
  return next;
}

/**
 * Send a message to Chrome extension via stdout
 */
function sendMessage(message) {
  const buffer = Buffer.from(JSON.stringify(message));
  const header = Buffer.alloc(4);
  header.writeUInt32LE(buffer.length, 0);

  try {
    process.stdout.write(header);
    process.stdout.write(buffer);
    log(`Sent message: ${safeJsonForLog(message)}`);
    return true;
  } catch (error) {
    log(`Failed to send message: ${error.message}`);
    return false;
  }
}

/**
 * Read a message from Chrome extension via stdin
 */
function readMessage(callback) {
  const MAX_NATIVE_MESSAGE_BYTES = 64 * 1024 * 1024;
  let buffered = Buffer.alloc(0);

  const flushBufferedMessages = () => {
    while (buffered.length >= 4) {
      const messageLength = buffered.readUInt32LE(0);
      if (messageLength <= 0 || messageLength > MAX_NATIVE_MESSAGE_BYTES) {
        log(`Invalid native message length: ${messageLength}; clearing stream buffer`);
        buffered = Buffer.alloc(0);
        return;
      }
      if (buffered.length < 4 + messageLength) {
        return;
      }

      const messageBuffer = buffered.subarray(4, 4 + messageLength);
      buffered = buffered.subarray(4 + messageLength);

      try {
        const message = JSON.parse(messageBuffer.toString('utf8'));
        log(`Received message: ${safeJsonForLog(message)}`);
        callback(message);
      } catch (error) {
        log(`Error parsing message: ${error.message}`);
      }
    }
  };

  process.stdin.on('data', chunk => {
    if (!Buffer.isBuffer(chunk) || chunk.length === 0) {
      return;
    }
    buffered = buffered.length === 0 ? chunk : Buffer.concat([buffered, chunk]);
    flushBufferedMessages();
  });

  process.stdin.on('error', error => {
    log(`stdin stream error: ${error.message}`);
  });

  process.stdin.resume();
}

// ─── Security ──────────────────────────────────────────────────────────────────

const crypto = require('crypto');

// Shared secret stored in a secure location
// In production, this should be generated during app installation and stored securely
const SECRET_FILE = path.join(userDataPath, '.extension-secret');
const HTTP_AUTH_HEADER = 'x-aglit-extension-secret';

let SHARED_SECRET = null;

/**
 * Load or generate shared secret
 */
function loadOrGenerateSecret() {
  try {
    if (fs.existsSync(SECRET_FILE)) {
      SHARED_SECRET = fs.readFileSync(SECRET_FILE, 'utf-8').trim();
      log('Loaded existing shared secret');
    } else {
      // Generate new secret
      SHARED_SECRET = crypto.randomBytes(32).toString('hex');
      fs.mkdirSync(path.dirname(SECRET_FILE), { recursive: true });
      fs.writeFileSync(SECRET_FILE, SHARED_SECRET, { mode: 0o600 });
      log('Generated new shared secret');
    }
  } catch (error) {
    log(`Error loading/generating secret: ${error.message}`);
    // Fallback to environment variable or default (not recommended for production)
    SHARED_SECRET = process.env.AGLIT_EXTENSION_SECRET || 'default-secret-change-me';
  }
}

/**
 * Verify message authentication
 */
function verifyMessageAuth(message) {
  // Special case: getSecret doesn't require auth (bootstrap case)
  if (message.type === 'getSecret') {
    return { valid: true, bootstrap: true };
  }

  if (!message.auth) {
    return { valid: false, error: 'Missing authentication' };
  }

  // Verify HMAC signature
  const { signature, timestamp } = message.auth;
  if (!signature || !timestamp) {
    return { valid: false, error: 'Invalid authentication format' };
  }

  // Check timestamp (prevent replay attacks - 5 minute window)
  const now = Date.now();
  const messageTime = parseInt(timestamp, 10);
  if (Math.abs(now - messageTime) > 5 * 60 * 1000) {
    return { valid: false, error: 'Message timestamp expired' };
  }

  // Verify signature
  const payload = JSON.stringify({ type: message.type, timestamp });
  const expectedSignature = crypto
    .createHmac('sha256', SHARED_SECRET)
    .update(payload)
    .digest('hex');

  if (signature !== expectedSignature) {
    return { valid: false, error: 'Invalid signature' };
  }

  return { valid: true };
}

/**
 * Create authentication for outgoing message
 */
function createMessageAuth(messageType) {
  const timestamp = Date.now().toString();
  const payload = JSON.stringify({ type: messageType, timestamp });
  const signature = crypto.createHmac('sha256', SHARED_SECRET).update(payload).digest('hex');

  return { signature, timestamp };
}

function verifyHttpCaller(req) {
  const candidate = String(req.headers[HTTP_AUTH_HEADER] || '').trim();
  const expected = String(SHARED_SECRET || '').trim();
  if (!candidate || !expected) {
    return false;
  }
  const candidateBuffer = Buffer.from(candidate, 'utf8');
  const expectedBuffer = Buffer.from(expected, 'utf8');
  return (
    candidateBuffer.length === expectedBuffer.length &&
    crypto.timingSafeEqual(candidateBuffer, expectedBuffer)
  );
}

// ─── HTTP Server for Desktop App ───────────────────────────────────────────────

const http = require('http');

// Pending requests waiting for extension responses
const pendingRequests = new Map();
let lastExtensionMessageAt = Date.now();
let requestIdCounter = 0;
const FORWARDED_REQUEST_TIMEOUT_DEFAULT_MS = 20_000;
const FORWARDED_REQUEST_TIMEOUT_MIN_MS = 1500;
const FORWARDED_REQUEST_TIMEOUT_MAX_MS = 120_000;
const NATIVE_HOST_PENDING_REQUESTS_MAX = 96;
const NATIVE_HOST_DISCONNECT_GRACE_MS = 15000;
let stdinDisconnected = false;
let shutdownTimer = null;
let httpServer = null;

function toSafeSlug(value) {
  const normalized =
    typeof value === 'string' && value.trim().length > 0 ? value.trim().toLowerCase() : '';
  const compact = normalized
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 56);
  return compact || `web-tool-${Date.now().toString(36)}`;
}

function truncateText(value, maxChars = 1800) {
  if (typeof value !== 'string') {
    return '';
  }
  if (value.length <= maxChars) {
    return value;
  }
  return `${value.slice(0, maxChars)}...[truncated ${value.length - maxChars} chars]`;
}

function normalizeRecordingTimeline(recording) {
  const events = Array.isArray(recording?.events) ? recording.events : [];
  const normalizedEvents = events.slice(0, 500).map((event, index) => {
    const details = event?.details && typeof event.details === 'object' ? event.details : {};
    return {
      sequence:
        typeof event?.sequence === 'number' && Number.isFinite(event.sequence)
          ? event.sequence
          : index + 1,
      timestampIso: typeof event?.timestampIso === 'string' ? event.timestampIso : null,
      eventType: typeof event?.eventType === 'string' ? event.eventType : 'unknown',
      tabId:
        typeof event?.tabId === 'number' && Number.isFinite(event.tabId)
          ? Math.trunc(event.tabId)
          : null,
      url: typeof event?.url === 'string' ? truncateText(event.url, 900) : '',
      title: typeof event?.title === 'string' ? truncateText(event.title, 260) : '',
      details:
        details && typeof details === 'object'
          ? JSON.parse(
              JSON.stringify(details, (key, value) => {
                if (typeof value !== 'string') {
                  return value;
                }
                if (key === 'backgroundScreenshotDataUrl') {
                  return truncateText(value, 80000);
                }
                return truncateText(value, 1200);
              })
            )
          : {},
    };
  });

  return {
    recordingId:
      typeof recording?.recordingId === 'string' && recording.recordingId.trim().length > 0
        ? recording.recordingId.trim()
        : `recording-${Date.now().toString(36)}`,
    recordingName:
      typeof recording?.recordingName === 'string' && recording.recordingName.trim().length > 0
        ? recording.recordingName.trim()
        : 'browser-actions',
    startedAt:
      typeof recording?.startedAt === 'string' && recording.startedAt.trim().length > 0
        ? recording.startedAt.trim()
        : null,
    endedAt:
      typeof recording?.endedAt === 'string' && recording.endedAt.trim().length > 0
        ? recording.endedAt.trim()
        : null,
    trackedTabIds: Array.isArray(recording?.trackedTabIds)
      ? recording.trackedTabIds
          .filter(tabId => Number.isInteger(tabId))
          .map(tabId => Math.trunc(tabId))
      : [],
    events: normalizedEvents,
  };
}

function buildCreateWebToolTaskMessage(options) {
  const prompt = truncateText(options?.userPrompt || '', 2400);
  const timeline = normalizeRecordingTimeline(options?.recording || {});
  const slug = toSafeSlug(prompt);
  const timelineJson = JSON.stringify(
    {
      recordingId: timeline.recordingId,
      recordingName: timeline.recordingName,
      startedAt: timeline.startedAt,
      endedAt: timeline.endedAt,
      trackedTabIds: timeline.trackedTabIds,
      totalEvents: timeline.events.length,
      events: timeline.events,
    },
    null,
    2
  );

  return `Run this Create Web Tool + Skill task.

User outcome:
${prompt}

Captured browser action timeline (raw CDP actions + notes):
\`\`\`json
${timelineJson}
\`\`\`

Execution requirements:
1. Create and maintain a dedicated local git repo at ~/aglit-ai/custom-web-tools/${slug}. Initialize git if missing and keep all generated automation files in this repo.
2. Build the automation as a custom web tool using the same schema/action contract patterns used by existing web tool actions (including predictable get_schema/action naming conventions).
3. Create a paired custom skill for this tool (1:1). The skill should clearly describe intent, expected inputs, safety considerations, and when to use the tool.
4. Convert the captured timeline into deterministic browser actions. Preserve "note" timeline entries as LLM hints/instructions while implementing.
5. Validate the generated tool end-to-end against the recorded flow. Re-run and fix until the tool works reliably.
6. Return:
   - local repo path
   - implemented schema/actions
   - custom skill content/structure and how it maps to the tool
   - validation steps + result
   - any blockers.

Important:
- Keep the run in a visible text chat with manual approvals enabled (no auto-approval).
- Explicitly test that the generated tool/actions properly execute before finishing.
- Ensure the custom skill gracefully captures and explains the created tool workflow.`;
}

function collectDesktopApiBaseUrls() {
  const explicitUrls = [];
  if (
    typeof process.env.AGLIT_API_URL === 'string' &&
    process.env.AGLIT_API_URL.trim().length > 0
  ) {
    explicitUrls.push(process.env.AGLIT_API_URL.trim());
  }

  const portCandidates = [
    process.env.SERVER_PORT,
    process.env.AGLIT_SERVER_PORT,
    '49117',
    '49217',
    '8081',
  ];

  for (const portValue of portCandidates) {
    const parsed = Number.parseInt(String(portValue || '').trim(), 10);
    if (!Number.isFinite(parsed) || parsed <= 0) {
      continue;
    }
    explicitUrls.push(`http://127.0.0.1:${parsed}`);
    explicitUrls.push(`http://localhost:${parsed}`);
  }

  return Array.from(new Set(explicitUrls));
}

function httpJsonRequest(baseUrl, requestPath, options = {}) {
  const method = options.method || 'GET';
  const body = options.body ? JSON.stringify(options.body) : null;
  const headers = {
    Accept: 'application/json',
    ...(body ? { 'Content-Type': 'application/json' } : {}),
    ...(options.headers || {}),
  };
  const timeoutMs =
    typeof options.timeoutMs === 'number' && Number.isFinite(options.timeoutMs)
      ? Math.max(500, Math.floor(options.timeoutMs))
      : DESKTOP_API_REQUEST_TIMEOUT_MS;

  return new Promise((resolve, reject) => {
    let parsed;
    try {
      parsed = new URL(requestPath, baseUrl);
    } catch (error) {
      reject(error);
      return;
    }

    const req = http.request(
      {
        method,
        hostname: parsed.hostname,
        port: parsed.port || 80,
        path: `${parsed.pathname}${parsed.search}`,
        headers,
      },
      res => {
        const chunks = [];
        res.on('data', chunk => chunks.push(chunk));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try {
            json = text ? JSON.parse(text) : null;
          } catch {
            json = null;
          }
          resolve({
            statusCode: res.statusCode || 0,
            headers: res.headers || {},
            text,
            json,
          });
        });
      }
    );

    req.on('error', reject);
    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error(`Request timed out after ${timeoutMs}ms`));
    });

    if (body) {
      req.write(body);
    }
    req.end();
  });
}

async function resolveDesktopApiBaseUrl() {
  const candidates = collectDesktopApiBaseUrls();
  for (const baseUrl of candidates) {
    try {
      const health = await httpJsonRequest(baseUrl, '/health', {
        method: 'GET',
        timeoutMs: DESKTOP_API_HEALTH_TIMEOUT_MS,
      });
      if (health.statusCode >= 200 && health.statusCode < 300) {
        return baseUrl.replace(/\/+$/, '');
      }
    } catch {
      // Try next candidate.
    }
  }
  return null;
}

async function fetchDesktopApiCsrfToken(baseUrl) {
  const csrfResponse = await httpJsonRequest(baseUrl, '/csrf-token', {
    method: 'GET',
    timeoutMs: DESKTOP_API_REQUEST_TIMEOUT_MS,
  }).catch(error => ({ error }));
  if (csrfResponse?.error) {
    return { ok: false, error: `Failed to fetch CSRF token: ${csrfResponse.error.message}` };
  }
  const csrfToken = csrfResponse?.json?.token;
  if (typeof csrfToken !== 'string' || csrfToken.trim().length === 0) {
    return { ok: false, error: 'Desktop API did not return a CSRF token.' };
  }
  return { ok: true, csrfToken: csrfToken.trim() };
}

async function initializeFocusedCreateWebToolSessionViaDesktopApi(baseUrl, csrfToken) {
  const initResponse = await httpJsonRequest(baseUrl, '/agents/root-agent/sessions/init', {
    method: 'POST',
    body: {
      focus: true,
      userInitiated: true,
    },
    headers: {
      'x-csrf-token': csrfToken,
    },
    timeoutMs: DESKTOP_API_REQUEST_TIMEOUT_MS,
  }).catch(error => ({ error }));

  if (initResponse?.error) {
    return {
      ok: false,
      error: `Failed to initialize root-agent chat session: ${initResponse.error.message}`,
    };
  }
  if (!(initResponse.statusCode >= 200 && initResponse.statusCode < 300)) {
    const errorMessage =
      initResponse?.json?.error?.message ||
      initResponse?.json?.error ||
      initResponse?.text ||
      `Desktop API returned HTTP ${initResponse.statusCode}`;
    return { ok: false, error: truncateText(String(errorMessage), 800) };
  }

  const responseBody = initResponse?.json || {};
  const chatSessionId =
    typeof responseBody?.sessionId === 'string' && responseBody.sessionId.trim().length > 0
      ? responseBody.sessionId.trim()
      : '';
  if (!chatSessionId) {
    return { ok: false, error: 'Desktop API did not return a sessionId for create web tool chat.' };
  }

  return {
    ok: true,
    chatSessionId,
  };
}

async function dispatchCreateWebToolTaskViaDesktopApi(baseUrl, csrfToken, chatSessionId, message) {
  const requestBody = {
    jsonrpc: '2.0',
    id: `ext-create-web-tool-${Date.now()}`,
    params: {
      name: 'p1_chat',
      arguments: {
        action: 'send_message',
        agent_id: 'root-agent',
        message: buildCreateWebToolTaskMessage(message),
        session_id: chatSessionId,
        focus: true,
      },
    },
    context: {
      sessionId: chatSessionId,
      conversationSessionId: chatSessionId,
      agentId: 'root-agent',
      userHidden: false,
    },
    _meta: {
      sessionId: chatSessionId,
      conversationSessionId: chatSessionId,
      stream: false,
      source: 'chrome-extension-recording',
      hiddenFromConversation: false,
      useDesktopApprovals: true,
    },
  };

  const executeResponse = await httpJsonRequest(baseUrl, '/agents/root-agent/tools/execute', {
    method: 'POST',
    body: requestBody,
    headers: {
      'x-csrf-token': csrfToken,
    },
    timeoutMs: DESKTOP_API_REQUEST_TIMEOUT_MS,
  }).catch(error => ({ error }));

  if (executeResponse?.error) {
    return {
      ok: false,
      error: `Failed to run create web tool task: ${executeResponse.error.message}`,
    };
  }

  if (!(executeResponse.statusCode >= 200 && executeResponse.statusCode < 300)) {
    const errorMessage =
      executeResponse?.json?.error?.message ||
      executeResponse?.json?.error ||
      executeResponse?.text ||
      `Desktop API returned HTTP ${executeResponse.statusCode}`;
    return { ok: false, error: truncateText(String(errorMessage), 800) };
  }

  return {
    ok: true,
    chatSessionId,
    desktopApiBaseUrl: baseUrl,
  };
}

async function initializeCreateWebToolTaskViaDesktopApi() {
  const baseUrl = await resolveDesktopApiBaseUrl();
  if (!baseUrl) {
    return { ok: false, error: 'Desktop API is not reachable.' };
  }

  const csrfResult = await fetchDesktopApiCsrfToken(baseUrl);
  if (!csrfResult.ok) {
    return csrfResult;
  }

  const sessionResult = await initializeFocusedCreateWebToolSessionViaDesktopApi(
    baseUrl,
    csrfResult.csrfToken
  );
  if (!sessionResult.ok) {
    return sessionResult;
  }

  return {
    ok: true,
    desktopApiBaseUrl: baseUrl,
    csrfToken: csrfResult.csrfToken,
    chatSessionId: sessionResult.chatSessionId,
  };
}

function clampForwardedRequestTimeout(timeoutMs) {
  if (!(Number.isFinite(timeoutMs) && timeoutMs > 0)) {
    return FORWARDED_REQUEST_TIMEOUT_DEFAULT_MS;
  }
  return Math.min(
    Math.max(Math.floor(timeoutMs), FORWARDED_REQUEST_TIMEOUT_MIN_MS),
    FORWARDED_REQUEST_TIMEOUT_MAX_MS
  );
}

function resolveForwardedRequestTimeoutMs(message) {
  const type = typeof message?.type === 'string' ? message.type : '';
  const requestedTimeoutMs =
    typeof message?.timeoutMs === 'number' && Number.isFinite(message.timeoutMs)
      ? Math.max(message.timeoutMs, 0)
      : null;

  if (requestedTimeoutMs !== null) {
    switch (type) {
      case 'dispatchMouseClick':
      case 'dispatchMouseWheel':
      case 'insertText':
      case 'dispatchKeyEvent':
      case 'sendDebuggerCommand':
        return clampForwardedRequestTimeout(requestedTimeoutMs + 30_000);
      case 'setFileInputFiles':
        return clampForwardedRequestTimeout(requestedTimeoutMs + 12_000);
      case 'openTab':
      case 'navigateTab':
        return clampForwardedRequestTimeout(requestedTimeoutMs + 8_000);
      default:
        return clampForwardedRequestTimeout(requestedTimeoutMs + 5000);
    }
  }

  switch (type) {
    case 'download':
      return FORWARDED_REQUEST_TIMEOUT_MAX_MS;
    case 'setFileInputFiles':
      return 30_000;
    case 'dispatchMouseClick':
    case 'dispatchMouseWheel':
    case 'insertText':
    case 'dispatchKeyEvent':
    case 'sendDebuggerCommand':
      return 45_000;
    case 'openTab':
    case 'navigateTab':
      return 22_000;
    default:
      return FORWARDED_REQUEST_TIMEOUT_DEFAULT_MS;
  }
}

function respondJson(res, statusCode, payload) {
  if (res.headersSent) {
    return;
  }
  res.writeHead(statusCode, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(payload));
}

function failPendingRequests(errorMessage, statusCode = 503) {
  if (pendingRequests.size === 0) {
    return;
  }
  const entries = Array.from(pendingRequests.entries());
  pendingRequests.clear();
  for (const [requestId, request] of entries) {
    respondJson(request.res, statusCode, {
      ok: false,
      error: errorMessage,
      requestId,
      retryable: true,
    });
  }
}

function scheduleShutdown(reason) {
  if (shutdownTimer) {
    return;
  }
  shutdownTimer = setTimeout(() => {
    log(`Native host exiting after disconnect grace period (${reason})`);
    cleanupPortFile();
    process.exit(0);
  }, NATIVE_HOST_DISCONNECT_GRACE_MS);
}

function handleStdinDisconnect(reason) {
  if (stdinDisconnected) {
    return;
  }
  stdinDisconnected = true;
  log(`Native host stdin disconnected (${reason}); entering graceful drain`);
  cleanupPortFile();
  failPendingRequests('Native extension connection closed');
  scheduleShutdown(reason);
}

/**
 * Start HTTP server for desktop app to send requests
 */
function startHttpServer() {
  const server = http.createServer((req, res) => {
    if (req.method === 'OPTIONS') {
      // Browser pages must never be able to preflight commands into this privileged bridge.
      res.writeHead(403, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ ok: false, error: 'Forbidden' }));
      return;
    }

    if (req.method === 'POST' && !verifyHttpCaller(req)) {
      res.writeHead(401, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ ok: false, error: 'Unauthorized' }));
      return;
    }

    if (req.method === 'HEAD' && req.url === '/health') {
      res.writeHead(200, { 'Cache-Control': 'no-store' });
      res.end();
      return;
    }

    if (req.method === 'GET' && req.url === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          ok: true,
          userDataPath,
          mode: nativeHostPortRange.mode,
          runtimeNodePath: process.execPath,
        })
      );
      return;
    }

    if (
      req.method === 'GET' &&
      typeof req.url === 'string' &&
      req.url.startsWith('/upload-file/')
    ) {
      pruneUploadFileTokens();
      const token = decodeURIComponent(req.url.slice('/upload-file/'.length)).trim();
      const entry = uploadFileTokens.get(token);
      if (!entry) {
        res.writeHead(404, {
          'Content-Type': 'application/json',
          'Access-Control-Allow-Origin': '*',
          'Cache-Control': 'no-store',
        });
        res.end(JSON.stringify({ ok: false, error: 'Upload token not found' }));
        return;
      }

      uploadFileTokens.delete(token);
      res.writeHead(200, {
        'Content-Type': entry.mimeType || 'application/octet-stream',
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, OPTIONS',
        'Cache-Control': 'no-store',
        'Content-Disposition': `inline; filename="${encodeURIComponent(entry.fileName)}"`,
      });
      const stream = fs.createReadStream(entry.filePath);
      stream.on('error', error => {
        log(`Upload file stream error: ${error.message}`);
        if (!res.headersSent) {
          res.writeHead(500, {
            'Content-Type': 'application/json',
            'Access-Control-Allow-Origin': '*',
            'Cache-Control': 'no-store',
          });
        }
        res.end(JSON.stringify({ ok: false, error: 'Failed to stream upload file' }));
      });
      stream.pipe(res);
      return;
    }

    if (req.method !== 'POST') {
      res.writeHead(405, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: 'Method not allowed' }));
      return;
    }

    if (stdinDisconnected) {
      respondJson(res, 503, {
        ok: false,
        error: 'Native extension connection closed',
        retryable: true,
      });
      return;
    }

    if (pendingRequests.size >= NATIVE_HOST_PENDING_REQUESTS_MAX) {
      respondJson(res, 503, {
        ok: false,
        error: 'Native host is busy; please retry shortly',
        retryable: true,
      });
      return;
    }

    let body = '';
    req.on('data', chunk => {
      body += chunk.toString();
    });

    req.on('end', () => {
      try {
        const message = JSON.parse(body);
        const requestId = `req_${++requestIdCounter}`;

        // Store pending request with response callback
        pendingRequests.set(requestId, { res, timestamp: Date.now() });

        // Forward to extension via native messaging
        message.requestId = requestId;
        const forwarded = handleMessage(message);
        if (!forwarded) {
          pendingRequests.delete(requestId);
          handleStdinDisconnect('forward-message-failed');
          respondJson(res, 503, {
            ok: false,
            error: 'Native extension transport unavailable',
            requestId,
            retryable: true,
          });
          return;
        }

        const requestTimeoutMs = resolveForwardedRequestTimeoutMs(message);
        setTimeout(() => {
          if (pendingRequests.has(requestId)) {
            pendingRequests.delete(requestId);
            respondJson(res, 504, { ok: false, error: 'Request timeout' });
            const staleMs = Date.now() - lastExtensionMessageAt;
            if (staleMs > 2 * 60 * 1000) {
              log(`No extension responses for ${staleMs}ms; entering graceful shutdown.`);
              handleStdinDisconnect('extension-unresponsive');
            }
          }
        }, requestTimeoutMs);
      } catch (error) {
        log(`HTTP request error: ${error.message}`);
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: error.message }));
      }
    });
  });
  httpServer = server;

  let port = nativeHostPortRange.start;
  const maxPort = nativeHostPortRange.end;
  log(
    `Using native host port range ${nativeHostPortRange.start}-${nativeHostPortRange.end} (${nativeHostPortRange.mode})`
  );

  const tryListen = () => {
    server.listen(port, '127.0.0.1', () => {
      boundPort = port;
      log(`HTTP server listening on http://127.0.0.1:${port}`);
      // Write port to file so desktop app can find it
      portFilePath = path.join(logDir, 'chrome-native-host.port');
      fs.writeFileSync(portFilePath, port.toString());
      sendMessage({ type: 'nativeHostReady', port });
    });
  };

  server.on('error', err => {
    if (err.code === 'EADDRINUSE' && port < maxPort) {
      port++;
      tryListen();
    } else {
      log(`HTTP server error: ${err.message}`);
    }
  });

  tryListen();
}

/**
 * Handle response from extension and send back to HTTP client
 */
function handleExtensionResponse(response) {
  const requestId = response.requestId;
  if (!requestId || !pendingRequests.has(requestId)) {
    log(`Received response for unknown request: ${requestId}`);
    return;
  }

  lastExtensionMessageAt = Date.now();
  const { res } = pendingRequests.get(requestId);
  pendingRequests.delete(requestId);

  if (!res.headersSent) {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(response));
  }
}

/**
 * Handle incoming messages from the Chrome extension via stdin
 */
function handleExtensionMessage(message) {
  if (stdinDisconnected) {
    return;
  }
  lastExtensionMessageAt = Date.now();
  // Check if this is a response to a pending HTTP request
  if (message.requestId && pendingRequests.has(message.requestId)) {
    handleExtensionResponse(message);
    return;
  }

  if (typeof message?.type === 'string' && message.type.startsWith('sharedScripts:')) {
    const requestId = message.requestId;
    const sendResponse = payload => sendMessage({ requestId, ...payload });

    if (message.type === 'sharedScripts:list') {
      const scripts = readSharedScripts();
      sendResponse({ ok: true, scripts });
      return;
    }

    if (message.type === 'sharedScripts:replace') {
      const scripts = Array.isArray(message.scripts) ? message.scripts : [];
      const ok = writeSharedScripts(scripts);
      sendResponse({ ok });
      return;
    }

    if (message.type === 'sharedScripts:add' || message.type === 'sharedScripts:update') {
      const scripts = readSharedScripts();
      const nextScripts = upsertSharedScript(scripts, message.script);
      const ok = writeSharedScripts(nextScripts);
      sendResponse({ ok });
      return;
    }

    if (message.type === 'sharedScripts:delete') {
      const scripts = readSharedScripts();
      const scriptId = message.scriptId;
      const nextScripts = scriptId ? scripts.filter(entry => entry?.id !== scriptId) : scripts;
      const ok = writeSharedScripts(nextScripts);
      sendResponse({ ok });
      return;
    }

    sendResponse({ ok: false, error: 'Unknown sharedScripts action' });
    return;
  }

  if (message?.type === 'uploadFiles:prepare') {
    const requestId = message.requestId;
    const sendResponse = payload => sendMessage({ requestId, ...payload });
    sendResponse(prepareUploadFiles(Array.isArray(message.files) ? message.files : []));
    return;
  }

  if (message?.type === 'extension:createWebToolTask') {
    const requestId = message.requestId;
    if (!requestId || typeof requestId !== 'string') {
      sendMessage({ ok: false, error: 'requestId is required for extension:createWebToolTask' });
      return;
    }
    // Acknowledge immediately so the extension UI never waits on desktop API latency.
    sendMessage({
      requestId,
      ok: true,
      started: true,
      queued: true,
    });

    initializeCreateWebToolTaskViaDesktopApi()
      .then(initResult => {
        if (!initResult?.ok) {
          log(
            `Create web tool task initialization failed: ${initResult?.error || 'unknown error'}`
          );
          return;
        }

        const chatSessionId = initResult.chatSessionId;
        log(`Create web tool chat initialized (session=${chatSessionId})`);

        // Dispatch task creation in the background after the chat is opened.
        dispatchCreateWebToolTaskViaDesktopApi(
          initResult.desktopApiBaseUrl,
          initResult.csrfToken,
          chatSessionId,
          {
            userPrompt: message.userPrompt,
            recording: message.recording,
          }
        )
          .then(payload => {
            if (payload?.ok) {
              log(
                `Create web tool task dispatched (session=${payload.chatSessionId || chatSessionId}, baseUrl=${payload.desktopApiBaseUrl || initResult.desktopApiBaseUrl || 'unknown'})`
              );
              return;
            }
            log(
              `Create web tool task dispatch failed (session=${chatSessionId}): ${payload?.error || 'unknown error'}`
            );
          })
          .catch(error => {
            log(
              `Create web tool task dispatch threw (session=${chatSessionId}): ${error?.message || 'unknown error'}`
            );
          });
      })
      .catch(error => {
        log(`Create web tool task initialization threw: ${error?.message || 'unknown error'}`);
      });
    return;
  }

  // Otherwise, handle as a normal message
  log(`Received message from extension: ${safeJsonForLog(message)}`);
}

/**
 * Handle incoming messages from the desktop app (via HTTP server)
 * and forward them to the Chrome extension
 */
function handleMessage(message) {
  if (stdinDisconnected) {
    return false;
  }
  // Don't verify auth for messages from HTTP server - they'll be forwarded with auth
  log(`Forwarding message to extension: ${message.type}`);
  const clientRequestId =
    typeof message?.clientRequestId === 'string' ? message.clientRequestId.trim() : '';
  let forwardedOk = true;
  const forwardMessage = payload => {
    const indicatorMetadata = {
      ...(message.suppressControlIndicator === true ? { suppressControlIndicator: true } : {}),
      ...(typeof message.controllerName === 'string'
        ? { controllerName: message.controllerName }
        : {}),
    };
    let ok = false;
    if (clientRequestId) {
      ok = sendMessage({
        ...indicatorMetadata,
        ...payload,
        clientRequestId,
      });
    } else {
      ok = sendMessage({ ...indicatorMetadata, ...payload });
    }
    if (!ok) {
      forwardedOk = false;
    }
    return ok;
  };

  switch (message.type) {
    case 'ping':
      // Forward ping request to extension
      forwardMessage({
        type: 'ping',
        requestId: message.requestId,
        auth: createMessageAuth('ping'),
      });
      break;

    case 'getSecret':
      // Special case: provide the shared secret to the extension
      // This allows the extension to initialize its auth on first connection
      log('Sending shared secret to extension');
      forwardMessage({
        ok: true,
        secret: SHARED_SECRET,
        auth: createMessageAuth('getSecret'),
      });
      break;

    case 'attach':
      forwardMessage({
        type: 'attach',
        tabId: message.tabId,
        persist: message.persist === true,
        requestId: message.requestId,
        auth: createMessageAuth('attach'),
      });
      break;

    case 'credentialAutofill':
      forwardMessage({
        type: 'credentialAutofill', tabId: message.tabId, origin: message.origin,
        username: message.username, password: message.password, submit: message.submit,
        requestId: message.requestId, auth: createMessageAuth('credentialAutofill'),
      });
      break;

    case 'executeScript':
      // Forward to extension
      forwardMessage({
        type: 'executeScript',
        code: message.code,
        tabId: message.tabId,
        timeoutMs: message.timeoutMs,
        controlIndicatorMutation: message.controlIndicatorMutation === true,
        requestId: message.requestId,
        auth: createMessageAuth('executeScript'),
      });
      break;

    case 'setFileInputFiles':
      // Prefer CDP-native file input population (no base64 / JS blob injection).
      forwardMessage({
        type: 'setFileInputFiles',
        selector: message.selector,
        files: message.filePaths || message.files,
        tabId: message.tabId,
        timeoutMs: message.timeoutMs,
        requestId: message.requestId,
        auth: createMessageAuth('setFileInputFiles'),
      });
      break;

    case 'evalRuntime':
      forwardMessage({
        type: 'evalRuntime',
        expression: message.expression,
        tabId: message.tabId,
        timeoutMs: message.timeoutMs,
        requestId: message.requestId,
        auth: createMessageAuth('evalRuntime'),
      });
      break;

    case 'getPageInfo':
      forwardMessage({
        type: 'getPageInfo',
        tabId: message.tabId,
        requestId: message.requestId,
        auth: createMessageAuth('getPageInfo'),
      });
      break;

    case 'setNetworkPolicy':
      forwardMessage({
        type: 'setNetworkPolicy',
        tabId: message.tabId,
        allowedOrigins: message.allowedOrigins,
        requestId: message.requestId,
        auth: createMessageAuth('setNetworkPolicy'),
      });
      break;

    case 'getNetworkLogs':
      forwardMessage({
        type: 'getNetworkLogs',
        requestId: message.requestId,
        auth: createMessageAuth('getNetworkLogs'),
      });
      break;

    case 'addScript':
      forwardMessage({
        type: 'addScript',
        name: message.name,
        code: message.code,
        matches: message.matches,
        excludeMatches: message.excludeMatches,
        runAt: message.runAt,
        enabled: message.enabled,
        observeDom: message.observeDom,
        createdByAgentId: message.createdByAgentId,
        createdBySessionId: message.createdBySessionId,
        requestId: message.requestId,
        auth: createMessageAuth('addScript'),
      });
      break;

    case 'updateScript':
      forwardMessage({
        type: 'updateScript',
        scriptId: message.scriptId,
        name: message.name,
        code: message.code,
        matches: message.matches,
        excludeMatches: message.excludeMatches,
        runAt: message.runAt,
        enabled: message.enabled,
        observeDom: message.observeDom,
        requestId: message.requestId,
        auth: createMessageAuth('updateScript'),
      });
      break;

    case 'captureScreenshot':
      forwardMessage({
        type: 'captureScreenshot',
        tabId: message.tabId,
        format: message.format,
        timeoutMs: message.timeoutMs,
        allowFocus: message.allowFocus,
        fromSurface: message.fromSurface,
        requestId: message.requestId,
        auth: createMessageAuth('captureScreenshot'),
      });
      break;

    case 'resetDebugger':
      forwardMessage({
        type: 'resetDebugger',
        tabId: message.tabId,
        requestId: message.requestId,
        auth: createMessageAuth('resetDebugger'),
      });
      break;

    case 'dispatchMouseClick':
      forwardMessage({
        type: 'dispatchMouseClick',
        tabId: message.tabId,
        x: message.x,
        y: message.y,
        button: message.button,
        clickCount: message.clickCount,
        requestId: message.requestId,
        auth: createMessageAuth('dispatchMouseClick'),
      });
      break;

    case 'dispatchMouseWheel':
      forwardMessage({
        type: 'dispatchMouseWheel',
        tabId: message.tabId,
        x: message.x,
        y: message.y,
        deltaX: message.deltaX,
        deltaY: message.deltaY,
        requestId: message.requestId,
        auth: createMessageAuth('dispatchMouseWheel'),
      });
      break;

    case 'insertText':
      forwardMessage({
        type: 'insertText',
        tabId: message.tabId,
        text: message.text,
        requestId: message.requestId,
        auth: createMessageAuth('insertText'),
      });
      break;

    case 'dispatchKeyEvent':
      forwardMessage({
        type: 'dispatchKeyEvent',
        tabId: message.tabId,
        keyEventType: message.keyEventType,
        key: message.key,
        code: message.code,
        text: message.text,
        windowsVirtualKeyCode: message.windowsVirtualKeyCode,
        nativeVirtualKeyCode: message.nativeVirtualKeyCode,
        modifiers: message.modifiers,
        commands: message.commands,
        events: message.events,
        requestId: message.requestId,
        auth: createMessageAuth('dispatchKeyEvent'),
      });
      break;

    case 'sendDebuggerCommand':
      forwardMessage({
        type: 'sendDebuggerCommand',
        tabId: message.tabId,
        method: message.method,
        params: message.params,
        requestId: message.requestId,
        auth: createMessageAuth('sendDebuggerCommand'),
      });
      break;

    case 'download':
      // Forward download request to extension
      forwardMessage({
        type: 'download',
        url: message.url,
        fileName: message.fileName,
        streamId: message.streamId,
        saveAs: message.saveAs,
        requestId: message.requestId,
        auth: createMessageAuth('download'),
      });
      break;

    case 'getDownloadProgress':
      // Forward download progress request to extension
      forwardMessage({
        type: 'getDownloadProgress',
        downloadId: message.downloadId,
        requestId: message.requestId,
        auth: createMessageAuth('getDownloadProgress'),
      });
      break;

    case 'listTabs':
      forwardMessage({
        type: 'listTabs',
        requestId: message.requestId,
        auth: createMessageAuth('listTabs'),
      });
      break;

    case 'openTab':
      forwardMessage({
        type: 'openTab',
        url: message.url,
        active: message.active,
        windowId: message.windowId,
        newWindow: message.newWindow,
        timeoutMs: message.timeoutMs,
        requestId: message.requestId,
        auth: createMessageAuth('openTab'),
      });
      break;

    case 'navigateTab':
      forwardMessage({
        type: 'navigateTab',
        url: message.url,
        tabId: message.tabId,
        timeoutMs: message.timeoutMs,
        requestId: message.requestId,
        auth: createMessageAuth('navigateTab'),
      });
      break;

    case 'closeTab':
      forwardMessage({
        type: 'closeTab',
        tabId: message.tabId,
        requestId: message.requestId,
        auth: createMessageAuth('closeTab'),
      });
      break;

    case 'switchTab':
      forwardMessage({
        type: 'switchTab',
        tabId: message.tabId,
        focusWindow: message.focusWindow,
        requestId: message.requestId,
        auth: createMessageAuth('switchTab'),
      });
      break;

    case 'startActionRecording':
      forwardMessage({
        type: 'startActionRecording',
        tabId: message.tabId,
        recordingId: message.recordingId,
        recordingName: message.recordingName,
        maxEvents: message.maxEvents,
        requestId: message.requestId,
        auth: createMessageAuth('startActionRecording'),
      });
      break;

    case 'stopActionRecording':
      forwardMessage({
        type: 'stopActionRecording',
        requestId: message.requestId,
        auth: createMessageAuth('stopActionRecording'),
      });
      break;

    case 'reloadExtension':
      forwardMessage({
        type: 'reloadExtension',
        expectedExtensionId: message.expectedExtensionId,
        expectedVersion: message.expectedVersion,
        requestId: message.requestId,
        auth: createMessageAuth('reloadExtension'),
      });
      break;

    case 'status':
      forwardMessage({
        type: 'status',
        requestId: message.requestId,
        auth: createMessageAuth('status'),
      });
      break;

    default:
      if (message.requestId && pendingRequests.has(message.requestId)) {
        handleExtensionResponse({
          ok: false,
          error: `Unknown message type: ${message.type}`,
          requestId: message.requestId,
        });
      } else {
        forwardMessage({
          ok: false,
          error: 'Unknown message type',
          auth: createMessageAuth('error'),
        });
      }
      break;
  }

  return forwardedOk;
}

// Main entry point
log('Native messaging host started');

// Load shared secret
loadOrGenerateSecret();

// Start HTTP server for desktop app communication
startHttpServer();

// Set stdin to binary mode (must be before reading)
// Don't call setEncoding - leave stdin in default Buffer mode
process.stdin.pause();

// Start reading messages from extension
readMessage(handleExtensionMessage);

process.stdin.on('end', () => {
  handleStdinDisconnect('end');
});

process.stdin.on('close', () => {
  handleStdinDisconnect('close');
});

// Handle process termination
process.on('SIGTERM', () => {
  log('Received SIGTERM, exiting');
  if (httpServer) {
    try {
      httpServer.close();
    } catch {}
  }
  cleanupPortFile();
  process.exit(0);
});

process.on('SIGINT', () => {
  log('Received SIGINT, exiting');
  if (httpServer) {
    try {
      httpServer.close();
    } catch {}
  }
  cleanupPortFile();
  process.exit(0);
});

process.on('exit', () => {
  cleanupPortFile();
});

log('Native messaging host ready');

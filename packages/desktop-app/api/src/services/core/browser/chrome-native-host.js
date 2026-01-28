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
const path = require('path');

// Log file for debugging (Chrome captures stdout, so we log to a file)
const logDir = path.join(process.env.HOME || '', 'Library/Application Support/Aglit AI (Dev)/logs');
const logFile = path.join(logDir, 'chrome-native-host.log');

function log(message) {
  try {
    fs.mkdirSync(logDir, { recursive: true });
    const timestamp = new Date().toISOString();
    fs.appendFileSync(logFile, `[${timestamp}] ${message}\n`);
  } catch (error) {
    // Ignore logging errors
  }
}

/**
 * Send a message to Chrome extension via stdout
 */
function sendMessage(message) {
  const buffer = Buffer.from(JSON.stringify(message));
  const header = Buffer.alloc(4);
  header.writeUInt32LE(buffer.length, 0);

  process.stdout.write(header);
  process.stdout.write(buffer);

  log(`Sent message: ${JSON.stringify(message)}`);
}

/**
 * Read a message from Chrome extension via stdin
 */
function readMessage(callback) {
  const headerBuffer = Buffer.alloc(4);
  let headerRead = 0;

  const onReadableHeader = () => {
    const chunk = process.stdin.read();
    if (!chunk) return;

    const toCopy = Math.min(chunk.length, 4 - headerRead);
    chunk.copy(headerBuffer, headerRead, 0, toCopy);
    headerRead += toCopy;

    if (headerRead === 4) {
      const messageLength = headerBuffer.readUInt32LE(0);
      process.stdin.removeListener('readable', onReadableHeader);

      // Read message body
      const messageBuffer = Buffer.alloc(messageLength);
      let messageRead = 0;

      // If there's remaining data from the header read, copy it
      if (chunk.length > toCopy) {
        const remaining = chunk.length - toCopy;
        const bodyToCopy = Math.min(remaining, messageLength);
        chunk.copy(messageBuffer, 0, toCopy, toCopy + bodyToCopy);
        messageRead += bodyToCopy;
      }

      const onReadableBody = () => {
        const bodyChunk = process.stdin.read();
        if (!bodyChunk) return;

        const bodyToCopy = Math.min(bodyChunk.length, messageLength - messageRead);
        bodyChunk.copy(messageBuffer, messageRead, 0, bodyToCopy);
        messageRead += bodyToCopy;

        if (messageRead === messageLength) {
          process.stdin.removeListener('readable', onReadableBody);
          try {
            const message = JSON.parse(messageBuffer.toString('utf8'));
            log(`Received message: ${JSON.stringify(message)}`);
            callback(message);
          } catch (error) {
            log(`Error parsing message: ${error.message}`);
          }

          // Continue reading next message
          readMessage(callback);
        }
      };

      if (messageRead < messageLength) {
        process.stdin.on('readable', onReadableBody);
      } else {
        try {
          const message = JSON.parse(messageBuffer.toString('utf8'));
          log(`Received message: ${JSON.stringify(message)}`);
          callback(message);
        } catch (error) {
          log(`Error parsing message: ${error.message}`);
        }

        // Continue reading next message
        readMessage(callback);
      }
    }
  };

  process.stdin.on('readable', onReadableHeader);
}

// ─── Security ──────────────────────────────────────────────────────────────────

const crypto = require('crypto');
const os = require('os');

// Shared secret stored in a secure location
// In production, this should be generated during app installation and stored securely
const SECRET_FILE = path.join(
  process.env.HOME || os.homedir(),
  'Library/Application Support/Aglit AI (Dev)/.extension-secret'
);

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

/**
 * Handle incoming messages from the Chrome extension
 */
function handleMessage(message) {
  // Verify authentication
  const authResult = verifyMessageAuth(message);
  if (!authResult.valid) {
    log(`Authentication failed: ${authResult.error}`);
    sendMessage({
      ok: false,
      error: 'Unauthorized: ' + authResult.error,
      code: 'AUTH_FAILED',
    });
    return;
  }

  log(`Authenticated message: ${message.type}`);

  switch (message.type) {
    case 'ping':
      sendMessage({
        ok: true,
        message: 'pong',
        auth: createMessageAuth('pong'),
      });
      break;

    case 'getSecret':
      // Special case: provide the shared secret to the extension
      // This allows the extension to initialize its auth on first connection
      log('Sending shared secret to extension');
      sendMessage({
        ok: true,
        secret: SHARED_SECRET,
        auth: createMessageAuth('getSecret'),
      });
      break;

    case 'executeScript':
      // TODO: Integrate with desktop app backend via HTTP
      sendMessage({
        ok: false,
        error: 'Not yet implemented',
        auth: createMessageAuth('executeScript'),
      });
      break;

    default:
      sendMessage({
        ok: false,
        error: 'Unknown message type',
        auth: createMessageAuth('error'),
      });
      break;
  }
}

// Main entry point
log('Native messaging host started');

// Load shared secret
loadOrGenerateSecret();

// Set stdin to binary mode
process.stdin.setEncoding(null);

// Start reading messages
readMessage(handleMessage);

// Handle process termination
process.on('SIGTERM', () => {
  log('Received SIGTERM, exiting');
  process.exit(0);
});

process.on('SIGINT', () => {
  log('Received SIGINT, exiting');
  process.exit(0);
});

log('Native messaging host ready');

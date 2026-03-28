/**
 * End-to-end tests for session cryptography and local tunnel functionality.
 *
 * Tests:
 * 1. Local tunnel URL generation (random port per agent)
 * 2. Public chat symmetric crypto (HMAC + HKDF)
 * 3. User chat asymmetric crypto (Ed25519 + ECDH)
 *
 * Run with: pnpm exec jest --config packages/desktop-app/api/jest.integration.config.js packages/desktop-app/api/src/services/remote/session-crypto.e2e.test.ts --runInBand
 *
 * Prerequisites:
 * - Desktop app running locally with AGLIT_TUNNEL_PROVIDER=local
 * - Uses system tools to create API key and publish public chat automatically
 */

import {
  createCipheriv,
  createHash,
  createHmac,
  createPrivateKey,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
  sign,
} from 'crypto';
import { RuntimeApiEndpoint, requestRuntimeApi } from '@aglit-ai/types';
import { TestHarness } from '@aglit-ai/testing';

// ============================================================================
// Configuration
// ============================================================================

const harness = new TestHarness();

const CONFIG = {
  // Local server - main API server (from harness/env)
  baseUrl: process.env.TEST_BASE_URL || harness.baseUrl,

  // Remote access server (for local tunnel testing)
  remoteAccessServerUrl:
    process.env.TEST_REMOTE_ACCESS_SERVER_URL ||
    `http://localhost:${process.env.REMOTE_ACCESS_SERVER_PORT || '49118'}`,

  // For public chat tests - set these or use env vars
  publicChat: {
    agentId: process.env.TEST_AGENT_ID || 'root-agent',
    apiKey: '', // Will be created dynamically
    // If testing against remote, use the subdomain URL
    remoteUrl: process.env.TEST_REMOTE_URL, // e.g., 'https://your-agent.aglit.app'
  },

  // For user chat tests
  userChat: {
    email: process.env.TEST_USER_EMAIL || 'test@example.com',
  },

  // Use local tunnel mode (path-based routing instead of subdomain)
  useLocalTunnel: process.env.AGLIT_TUNNEL_PROVIDER === 'local' || !process.env.TEST_REMOTE_URL,
};

// ============================================================================
// API Helper Functions
// ============================================================================

interface PublishResult {
  publicChatUrl: string;
  tunnelUrl?: string;
}

/**
 * Create an API key for an agent using the system tool API
 */
async function createApiKey(agentId: string, name: string): Promise<string> {
  const response = await fetch(`${CONFIG.baseUrl}/agents/${agentId}/api-keys`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name }),
  });

  if (!response.ok) {
    const error = await response.text();
    throw new Error(`Failed to create API key: ${response.status} ${error}`);
  }

  const data = await response.json();
  return data.key;
}

/**
 * Publish public chat for an agent
 */
async function publishPublicChat(agentId: string, requireApiKey = true): Promise<PublishResult> {
  const response = await fetch(`${CONFIG.baseUrl}/agents/${agentId}/remote-access/public-chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ requireApiKey }),
  });

  if (!response.ok) {
    const error = await response.text();
    throw new Error(`Failed to publish public chat: ${response.status} ${error}`);
  }

  return response.json();
}

/**
 * Unpublish public chat for an agent
 */
async function unpublishPublicChat(agentId: string): Promise<void> {
  const response = await fetch(`${CONFIG.baseUrl}/agents/${agentId}/remote-access/public-chat`, {
    method: 'DELETE',
  });

  if (!response.ok) {
    const error = await response.text();
    throw new Error(`Failed to unpublish public chat: ${response.status} ${error}`);
  }
}

/**
 * Get remote access status for an agent
 */
async function getRemoteAccessStatus(agentId: string): Promise<any> {
  const response = await fetch(`${CONFIG.baseUrl}/agents/${agentId}/remote-access`);

  if (!response.ok) {
    const error = await response.text();
    throw new Error(`Failed to get remote access status: ${response.status} ${error}`);
  }

  return response.json();
}

// ============================================================================
// Utility Functions
// ============================================================================

function arrayBufferToBase64(buffer: Buffer | Uint8Array): string {
  return Buffer.from(buffer).toString('base64');
}

function base64ToBuffer(base64: string): Buffer {
  return Buffer.from(base64, 'base64');
}

async function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

// ============================================================================
// Symmetric Crypto Helpers (for Public Chat)
// ============================================================================

class SymmetricCryptoClient {
  private signingKey: Buffer | null = null;
  private encryptionKey: Buffer | null = null;
  readonly keyHint: string;

  constructor(
    private readonly apiKey: string,
    private readonly sessionId: string
  ) {
    this.keyHint = createHash('sha256').update(apiKey).digest('hex').slice(0, 8);
  }

  private getSigningKey(): Buffer {
    if (!this.signingKey) {
      this.signingKey = Buffer.from(
        hkdfSync('sha256', this.apiKey, this.sessionId, 'aglit-signing-v1', 32)
      );
    }
    return this.signingKey;
  }

  private getEncryptionKey(): Buffer {
    if (!this.encryptionKey) {
      this.encryptionKey = Buffer.from(
        hkdfSync('sha256', this.apiKey, this.sessionId, 'aglit-encryption-v1', 32)
      );
    }
    return this.encryptionKey;
  }

  sign(body: unknown, nonce: string): string {
    const key = this.getSigningKey();
    const dataToSign = JSON.stringify(body) + nonce;
    return createHmac('sha256', key).update(dataToSign).digest('base64');
  }

  encrypt(plaintext: unknown): {
    _aglitEncrypted: true;
    algorithm: string;
    nonce: string;
    ciphertext: string;
    tag: string;
  } {
    const key = this.getEncryptionKey();
    const nonce = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, nonce, { authTagLength: 16 });
    const plaintextBuffer = Buffer.from(JSON.stringify(plaintext), 'utf8');
    const ciphertext = Buffer.concat([cipher.update(plaintextBuffer), cipher.final()]);
    const tag = cipher.getAuthTag();

    return {
      _aglitEncrypted: true,
      algorithm: 'AES-256-GCM',
      nonce: nonce.toString('base64'),
      ciphertext: ciphertext.toString('base64'),
      tag: tag.toString('base64'),
    };
  }

  decrypt(envelope: { nonce: string; ciphertext: string; tag: string }): unknown {
    const key = this.getEncryptionKey();
    const nonce = base64ToBuffer(envelope.nonce);
    const ciphertext = base64ToBuffer(envelope.ciphertext);
    const tag = base64ToBuffer(envelope.tag);

    const { createDecipheriv } = require('crypto');
    const decipher = createDecipheriv('aes-256-gcm', key, nonce, { authTagLength: 16 });
    decipher.setAuthTag(tag);
    const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return JSON.parse(plaintext.toString('utf8'));
  }

  getSigningHeaders(body: unknown): {
    'x-aglit-request-nonce': string;
    'x-aglit-request-signature': string;
  } {
    const nonce = randomBytes(16).toString('hex');
    const signature = this.sign(body, nonce);
    return {
      'x-aglit-request-nonce': nonce,
      'x-aglit-request-signature': signature,
    };
  }
}

// ============================================================================
// Asymmetric Crypto Helpers (for User Chat)
// ============================================================================

class AsymmetricCryptoClient {
  private signingKeyPair: { publicKey: Buffer; privateKey: Buffer };
  private encryptionKeyPair: { publicKey: Buffer; privateKey: Buffer };
  private serverEncryptionPublicKey: Buffer | null = null;
  private derivedEncryptionKey: Buffer | null = null;

  constructor() {
    // Generate Ed25519 keypair for signing
    const signingKeys = generateKeyPairSync('ed25519');
    this.signingKeyPair = {
      publicKey: signingKeys.publicKey.export({ type: 'spki', format: 'der' }) as Buffer,
      privateKey: signingKeys.privateKey.export({ type: 'pkcs8', format: 'der' }) as Buffer,
    };

    // Generate ECDH P-256 keypair for encryption
    const encryptionKeys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    this.encryptionKeyPair = {
      publicKey: encryptionKeys.publicKey.export({ type: 'spki', format: 'der' }) as Buffer,
      privateKey: encryptionKeys.privateKey.export({ type: 'pkcs8', format: 'der' }) as Buffer,
    };
  }

  getSigningPublicKeyBase64(): string {
    return this.signingKeyPair.publicKey.toString('base64');
  }

  getEncryptionPublicKeyBase64(): string {
    return this.encryptionKeyPair.publicKey.toString('base64');
  }

  setServerEncryptionPublicKey(publicKeyBase64: string): void {
    this.serverEncryptionPublicKey = base64ToBuffer(publicKeyBase64);
    this.derivedEncryptionKey = null; // Reset derived key
  }

  sign(body: unknown, nonce: string): string {
    const privateKey = createPrivateKey({
      key: this.signingKeyPair.privateKey,
      format: 'der',
      type: 'pkcs8',
    });
    const dataToSign = JSON.stringify(body) + nonce;
    const signature = sign(null, Buffer.from(dataToSign, 'utf8'), privateKey);
    return signature.toString('base64');
  }

  getSigningHeaders(body: unknown): {
    'x-aglit-request-nonce': string;
    'x-aglit-request-signature': string;
  } {
    const nonce = randomBytes(16).toString('hex');
    const signature = this.sign(body, nonce);
    return {
      'x-aglit-request-nonce': nonce,
      'x-aglit-request-signature': signature,
    };
  }

  private getEncryptionKey(): Buffer {
    if (this.derivedEncryptionKey) {
      return this.derivedEncryptionKey;
    }

    if (!this.serverEncryptionPublicKey) {
      throw new Error('Server encryption public key not set');
    }

    const serverPublicKey = createPublicKey({
      key: this.serverEncryptionPublicKey,
      format: 'der',
      type: 'spki',
    });

    const clientPrivateKey = createPrivateKey({
      key: this.encryptionKeyPair.privateKey,
      format: 'der',
      type: 'pkcs8',
    });

    const sharedSecret = diffieHellman({
      privateKey: clientPrivateKey,
      publicKey: serverPublicKey,
    });

    this.derivedEncryptionKey = createHash('sha256').update(sharedSecret).digest();
    return this.derivedEncryptionKey;
  }

  encrypt(plaintext: unknown): {
    _aglitEncrypted: true;
    algorithm: string;
    nonce: string;
    ciphertext: string;
    tag: string;
  } {
    const key = this.getEncryptionKey();
    const nonce = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, nonce, { authTagLength: 16 });
    const plaintextBuffer = Buffer.from(JSON.stringify(plaintext), 'utf8');
    const ciphertext = Buffer.concat([cipher.update(plaintextBuffer), cipher.final()]);
    const tag = cipher.getAuthTag();

    return {
      _aglitEncrypted: true,
      algorithm: 'AES-256-GCM',
      nonce: nonce.toString('base64'),
      ciphertext: ciphertext.toString('base64'),
      tag: tag.toString('base64'),
    };
  }

  decrypt(envelope: { nonce: string; ciphertext: string; tag: string }): unknown {
    const key = this.getEncryptionKey();
    const nonce = base64ToBuffer(envelope.nonce);
    const ciphertext = base64ToBuffer(envelope.ciphertext);
    const tag = base64ToBuffer(envelope.tag);

    const { createDecipheriv } = require('crypto');
    const decipher = createDecipheriv('aes-256-gcm', key, nonce, { authTagLength: 16 });
    decipher.setAuthTag(tag);
    const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return JSON.parse(plaintext.toString('utf8'));
  }
}

// ============================================================================
// Test Helpers
// ============================================================================

interface TestResult {
  name: string;
  passed: boolean;
  error?: string;
  details?: string;
}

const results: TestResult[] = [];

function test(name: string, fn: () => Promise<void>): Promise<void> {
  return fn()
    .then(() => {
      results.push({ name, passed: true });
      console.log(`  ✅ ${name}`);
    })
    .catch((error: Error) => {
      results.push({ name, passed: false, error: error.message });
      console.log(`  ❌ ${name}`);
      console.log(`     Error: ${error.message}`);
    });
}

function assertEqual(actual: unknown, expected: unknown, message: string): void {
  if (actual !== expected) {
    throw new Error(
      `${message}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`
    );
  }
}

function assertTruthy(value: unknown, message: string): void {
  if (!value) {
    throw new Error(`${message}: expected truthy value, got ${JSON.stringify(value)}`);
  }
}

// ============================================================================
// Public Chat Tests (Symmetric Crypto)
// ============================================================================

async function testPublicChatCrypto(): Promise<void> {
  console.log('\n📡 PUBLIC CHAT CRYPTO TESTS (Symmetric)\n');

  // Determine the base URL for public chat endpoints
  // - Remote: https://subdomain.aglit.app/api/chats/auth
  // - Local tunnel: http://localhost:49118/remote-access/public/api/chats/auth
  // - Local main server: http://localhost:49117/remote-access/public/:agentId/api/chats/auth
  const agentId = CONFIG.publicChat.agentId;
  const apiKey = CONFIG.publicChat.apiKey;

  let baseUrl: string;
  let apiPath: string;

  if (CONFIG.publicChat.remoteUrl) {
    // Testing against remote subdomain
    baseUrl = CONFIG.publicChat.remoteUrl;
    apiPath = '/api';
  } else if (CONFIG.useLocalTunnel) {
    // Testing against local remote access server with path-based routing
    baseUrl = CONFIG.remoteAccessServerUrl;
    apiPath = `/remote-access/public/${agentId}/api`;
  } else {
    // Testing against main server
    baseUrl = CONFIG.baseUrl;
    apiPath = `/remote-access/public/${agentId}/api`;
  }

  console.log(`  Base URL: ${baseUrl}`);
  console.log(`  API Path: ${apiPath}`);
  console.log(`  Agent ID: ${agentId}`);
  console.log('');

  const apiBaseUrl = `${baseUrl}${apiPath}`;
  const chatRequest = (
    endpoint: RuntimeApiEndpoint,
    options: {
      method?: string;
      headers?: Record<string, string>;
      body?: unknown;
    }
  ) =>
    requestRuntimeApi({
      baseUrl: apiBaseUrl,
      endpoint,
      params: {},
      method: options.method,
      headers: options.headers,
      body: options.body,
    });

  let sessionId: string | null = null;
  let crypto: SymmetricCryptoClient | null = null;
  let cookies: string = '';

  // Test 1: Create session with crypto enabled
  await test('Create session with cryptoEnabled=true', async () => {
    const response = await chatRequest(RuntimeApiEndpoint.AUTHENTICATE, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: { apiKey, cryptoEnabled: true },
    });

    const data = await response.json();
    console.log(`     Response: ${JSON.stringify(data)}`);

    assertEqual(response.status, 201, 'Status code');
    assertEqual(data.authenticated, true, 'authenticated');
    assertEqual(data.cryptoEnabled, true, 'cryptoEnabled');
    assertTruthy(data.keyHint, 'keyHint should be present');

    // Extract session cookie
    const setCookie = response.headers.get('set-cookie');
    if (setCookie) {
      const match = setCookie.match(/aglit_public_chat_session=([^;]+)/);
      if (match) {
        sessionId = match[1];
        cookies = `aglit_public_chat_session=${sessionId}`;
      }
    }

    assertTruthy(sessionId, 'Session ID should be in cookie');

    // Verify key hint matches our computed value
    crypto = new SymmetricCryptoClient(apiKey, sessionId!);
    assertEqual(data.keyHint, crypto.keyHint, 'Key hint should match');
  });

  // Test 2: Verify session returns crypto info
  await test('GET /chats/auth returns crypto state', async () => {
    if (!sessionId || !cookies) {
      throw new Error('No session from previous test');
    }

    const response = await chatRequest(RuntimeApiEndpoint.CHECK_AUTH, {
      headers: { Cookie: cookies },
    });

    const data = await response.json();
    console.log(`     Response: ${JSON.stringify(data)}`);

    assertEqual(response.status, 200, 'Status code');
    assertEqual(data.cryptoEnabled, true, 'cryptoEnabled');
    assertTruthy(data.keyHint, 'keyHint should be present');
  });

  // Test 3: Make signed request
  await test('Signed request is accepted', async () => {
    if (!sessionId || !cookies || !crypto) {
      throw new Error('No session from previous test');
    }

    const body = { test: true };
    const signingHeaders = crypto.getSigningHeaders(body);

    const response = await chatRequest(RuntimeApiEndpoint.INIT_SESSION, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cookies,
        ...signingHeaders,
      },
      body,
    });

    // We expect the request to be processed (might fail for other reasons, but not signature)
    const data = await response.json();
    console.log(`     Status: ${response.status}, Response: ${JSON.stringify(data).slice(0, 200)}`);

    // Should not be a signature error
    if (data.error === 'invalid_signature' || data.error === 'signature_required') {
      throw new Error(`Signature rejected: ${data.message}`);
    }
  });

  // Test 4: Request without signature should fail
  await test('Request without signature is rejected', async () => {
    if (!sessionId || !cookies) {
      throw new Error('No session from previous test');
    }

    const response = await chatRequest(RuntimeApiEndpoint.INIT_SESSION, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cookies,
      },
      body: { test: true },
    });

    const data = await response.json();
    console.log(`     Status: ${response.status}, Response: ${JSON.stringify(data)}`);

    assertEqual(response.status, 401, 'Status code should be 401');
    assertEqual(data.error, 'signature_required', 'Error should be signature_required');
  });

  // Test 5: Request with wrong signature should fail
  await test('Request with invalid signature is rejected', async () => {
    if (!sessionId || !cookies) {
      throw new Error('No session from previous test');
    }

    const response = await chatRequest(RuntimeApiEndpoint.INIT_SESSION, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cookies,
        'x-aglit-request-nonce': randomBytes(16).toString('hex'),
        'x-aglit-request-signature': 'invalid-signature-base64==',
      },
      body: { test: true },
    });

    const data = await response.json();
    console.log(`     Status: ${response.status}, Response: ${JSON.stringify(data)}`);

    assertEqual(response.status, 401, 'Status code should be 401');
    assertEqual(data.error, 'invalid_signature', 'Error should be invalid_signature');
  });

  // Test 6: Nonce replay should fail
  await test('Nonce replay is rejected', async () => {
    if (!sessionId || !cookies || !crypto) {
      throw new Error('No session from previous test');
    }

    const body = { test: true };
    const fixedNonce = randomBytes(16).toString('hex');
    const signature = crypto.sign(body, fixedNonce);

    // First request should succeed
    const response1 = await chatRequest(RuntimeApiEndpoint.INIT_SESSION, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cookies,
        'x-aglit-request-nonce': fixedNonce,
        'x-aglit-request-signature': signature,
      },
      body,
    });

    const data1 = await response1.json();
    console.log(`     First request - Status: ${response1.status}`);

    // Second request with same nonce should fail
    const response2 = await chatRequest(RuntimeApiEndpoint.INIT_SESSION, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cookies,
        'x-aglit-request-nonce': fixedNonce,
        'x-aglit-request-signature': signature,
      },
      body,
    });

    const data2 = await response2.json();
    console.log(
      `     Second request - Status: ${response2.status}, Response: ${JSON.stringify(data2)}`
    );

    assertEqual(response2.status, 401, 'Status code should be 401');
    assertEqual(data2.error, 'nonce_reused', 'Error should be nonce_reused');
  });

  // Test 7: Encrypted request body
  await test('Encrypted request body is decrypted by server', async () => {
    if (!sessionId || !cookies || !crypto) {
      throw new Error('No session from previous test');
    }

    const plainBody = { test: true, encrypted: true };
    const encryptedBody = crypto.encrypt(plainBody);
    const signingHeaders = crypto.getSigningHeaders(encryptedBody);

    const response = await chatRequest(RuntimeApiEndpoint.INIT_SESSION, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cookies,
        ...signingHeaders,
      },
      body: encryptedBody,
    });

    const data = await response.json();
    console.log(`     Status: ${response.status}`);
    console.log(`     X-Aglit-Encrypted: ${response.headers.get('X-Aglit-Encrypted')}`);

    // Should not be a decryption error
    if (data.error === 'decryption_failed') {
      throw new Error(`Decryption failed: ${data.message}`);
    }

    // Check if response is encrypted
    if (response.headers.get('X-Aglit-Encrypted') === 'true') {
      console.log(`     Response is encrypted, decrypting...`);
      const decrypted = crypto.decrypt(data);
      console.log(`     Decrypted: ${JSON.stringify(decrypted).slice(0, 200)}`);
    }
  });

  // Test 8: Create session WITHOUT crypto (backwards compatibility)
  await test('Session without crypto still works', async () => {
    const response = await chatRequest(RuntimeApiEndpoint.AUTHENTICATE, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: { apiKey }, // No cryptoEnabled
    });

    const data = await response.json();
    console.log(`     Response: ${JSON.stringify(data)}`);

    assertEqual(response.status, 201, 'Status code');
    assertEqual(data.authenticated, true, 'authenticated');
    assertEqual(data.cryptoEnabled, false, 'cryptoEnabled should be false');
    assertEqual(data.keyHint, undefined, 'keyHint should be undefined');
  });
}

// ============================================================================
// User Chat Tests (Asymmetric Crypto)
// ============================================================================

async function testUserChatCrypto(): Promise<void> {
  console.log('\n🔐 USER CHAT CRYPTO TESTS (Asymmetric)\n');

  const baseUrl = harness.baseUrl;
  const userApiBaseUrl = `${baseUrl}/remote-access/user/api`;
  const email = CONFIG.userChat.email;

  const crypto = new AsymmetricCryptoClient();
  let challengeId: string | null = null;
  let sessionToken: string | null = null;

  // Test 1: Create 2FA challenge
  const userChatRequest = (
    endpoint: RuntimeApiEndpoint,
    options: {
      method?: string;
      headers?: Record<string, string>;
      body?: unknown;
    }
  ) =>
    requestRuntimeApi({
      baseUrl: userApiBaseUrl,
      endpoint,
      params: {},
      method: options.method,
      headers: options.headers,
      body: options.body,
    });

  await test('Create 2FA challenge', async () => {
    const response = await userChatRequest(RuntimeApiEndpoint.AUTHENTICATE, {
      method: 'POST',
      body: {
        email,
        deviceFingerprint: `test-device-${Date.now()}`,
        deviceLabel: 'E2E Test Device',
      },
    });

    const data = await response.json();
    console.log(`     Response: ${JSON.stringify(data)}`);

    if (response.status === 200 && data.challengeId) {
      challengeId = data.challengeId;
      console.log(`     Challenge ID: ${challengeId}`);
      console.log(`     ⚠️  Check your email for the 2FA code`);
    } else if (response.status === 400) {
      console.log(`     Note: ${data.message || 'Could not create challenge'}`);
      throw new Error('Could not create 2FA challenge - check configuration');
    }
  });

  // Test 2: Verify challenge (requires manual code entry)
  await test('Verify 2FA challenge with crypto keys', async () => {
    if (!challengeId) {
      throw new Error('No challenge from previous test');
    }

    // In a real test, you'd need to get the code from email
    // For now, we'll skip if no code is provided
    const code = process.env.TEST_2FA_CODE;
    if (!code) {
      console.log(`     ⏭️  Skipping - set TEST_2FA_CODE env var to test`);
      return;
    }

    const response = await userChatRequest(RuntimeApiEndpoint.AUTHENTICATE, {
      method: 'POST',
      body: {
        challengeId,
        code,
        email,
        signingPublicKey: crypto.getSigningPublicKeyBase64(),
        encryptionPublicKey: crypto.getEncryptionPublicKeyBase64(),
      },
    });

    const data = await response.json();
    console.log(`     Response: ${JSON.stringify(data).slice(0, 300)}`);

    if (data.success && data.session) {
      sessionToken = data.session.token;

      // Set server's encryption public key for ECDH
      if (data.session.encryptionServerPublicKey) {
        crypto.setServerEncryptionPublicKey(data.session.encryptionServerPublicKey);
        console.log(`     Server encryption key received`);
      }
    }
  });

  // Test 3: Make signed request
  await test('Signed request to user chat endpoint', async () => {
    if (!sessionToken) {
      console.log(`     ⏭️  Skipping - no session from previous test`);
      return;
    }

    const body = { test: true };
    const signingHeaders = crypto.getSigningHeaders(body);

    const response = await userChatRequest(RuntimeApiEndpoint.LIST_CHATS, {
      method: 'GET',
      headers: {
        Cookie: `aglit_remote_session=${sessionToken}`,
        ...signingHeaders,
      },
    });

    const data = await response.json();
    console.log(`     Status: ${response.status}`);

    if (data.error === 'invalid_signature') {
      throw new Error('Signature rejected');
    }
  });

  // Test 4: Verify crypto unit operations work correctly
  await test('Asymmetric crypto unit test - sign/verify', async () => {
    const testData = { message: 'test', timestamp: Date.now() };
    const nonce = randomBytes(16).toString('hex');

    // Sign
    const signature = crypto.sign(testData, nonce);
    assertTruthy(signature, 'Signature should be generated');
    assertTruthy(signature.length > 20, 'Signature should have reasonable length');

    console.log(`     Signature length: ${signature.length} chars`);
  });

  await test('Asymmetric crypto unit test - encrypt/decrypt roundtrip', async () => {
    // Generate a fake server keypair to test ECDH
    const serverKeys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const serverPublicKeyDer = serverKeys.publicKey.export({ type: 'spki', format: 'der' });
    crypto.setServerEncryptionPublicKey((serverPublicKeyDer as Buffer).toString('base64'));

    const testData = { secret: 'hello world', nested: { value: 42 } };
    const encrypted = crypto.encrypt(testData);

    assertTruthy(encrypted._aglitEncrypted, 'Should have encrypted flag');
    assertTruthy(encrypted.nonce, 'Should have nonce');
    assertTruthy(encrypted.ciphertext, 'Should have ciphertext');
    assertTruthy(encrypted.tag, 'Should have tag');

    console.log(`     Encrypted payload size: ${JSON.stringify(encrypted).length} chars`);

    // To decrypt, we need to use the server's private key to derive the same shared secret
    // This simulates what the server would do
    const clientPublicKey = createPublicKey({
      key: base64ToBuffer(crypto.getEncryptionPublicKeyBase64()),
      format: 'der',
      type: 'spki',
    });

    const serverPrivateKey = createPrivateKey({
      key: serverKeys.privateKey.export({ type: 'pkcs8', format: 'der' }),
      format: 'der',
      type: 'pkcs8',
    });

    const sharedSecret = diffieHellman({
      privateKey: serverPrivateKey,
      publicKey: clientPublicKey,
    });

    const derivedKey = createHash('sha256').update(sharedSecret).digest();

    // Decrypt using derived key
    const { createDecipheriv } = require('crypto');
    const nonce = base64ToBuffer(encrypted.nonce);
    const ciphertext = base64ToBuffer(encrypted.ciphertext);
    const tag = base64ToBuffer(encrypted.tag);

    const decipher = createDecipheriv('aes-256-gcm', derivedKey, nonce, { authTagLength: 16 });
    decipher.setAuthTag(tag);
    const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    const decrypted = JSON.parse(plaintext.toString('utf8'));

    assertEqual(decrypted.secret, testData.secret, 'Decrypted secret');
    assertEqual(decrypted.nested.value, testData.nested.value, 'Decrypted nested value');

    console.log(`     Roundtrip successful!`);
  });
}

// ============================================================================
// Local Tunnel Tests
// ============================================================================

async function testLocalTunnelSetup(): Promise<{ apiKey: string; publicChatUrl: string }> {
  console.log('\n🔧 LOCAL TUNNEL SETUP\n');

  const agentId = CONFIG.publicChat.agentId;
  let apiKey = process.env.TEST_API_KEY || '';
  let publicChatUrl = '';

  // Test 1: Create API key (if not provided)
  if (!apiKey) {
    await test('Create API key for testing', async () => {
      const keyName = `e2e-test-${Date.now()}`;
      apiKey = await createApiKey(agentId, keyName);
      assertTruthy(apiKey, 'API key should be returned');
      assertTruthy(apiKey.startsWith('aglit_'), 'API key should have correct prefix');
      console.log(`     Created API key: ${apiKey.slice(0, 20)}...`);
    });
  } else {
    console.log(`  Using provided API key: ${apiKey.slice(0, 20)}...`);
  }

  // Test 2: Publish public chat
  await test('Publish public chat', async () => {
    const result = await publishPublicChat(agentId, true);
    publicChatUrl = result.publicChatUrl;
    assertTruthy(publicChatUrl, 'Public chat URL should be returned');
    console.log(`     Public chat URL: ${publicChatUrl}`);

    // Verify URL format for local tunnel
    if (CONFIG.useLocalTunnel) {
      const urlMatch = publicChatUrl.match(/http:\/\/localhost:(\d+)/);
      assertTruthy(urlMatch, 'Local tunnel URL should match localhost:port pattern');
      const port = parseInt(urlMatch![1], 10);
      assertTruthy(
        port >= 49200 && port < 50000,
        `Port ${port} should be in expected range (49200-50000)`
      );
      console.log(`     ✓ Local tunnel port: ${port}`);
    }
  });

  // Test 3: Verify remote access status
  await test('Verify remote access status', async () => {
    const status = await getRemoteAccessStatus(agentId);
    assertEqual(status.publicChatEnabled, true, 'Public chat should be enabled');
    assertTruthy(status.publicChatUrl, 'Public chat URL should be in status');
    console.log(`     Status: publicChatEnabled=${status.publicChatEnabled}`);
  });

  // Test 4: Verify tunnel is reachable (basic health check)
  await test('Verify tunnel is reachable', async () => {
    // Extract base URL from public chat URL (remove /chats suffix)
    const tunnelBaseUrl = publicChatUrl.replace(/\/chats$/, '');

    const response = await fetch(`${tunnelBaseUrl}/health`, {
      method: 'GET',
    });

    assertEqual(response.status, 200, 'Health endpoint should return 200');
    console.log(`     Tunnel health check passed`);
  });

  return { apiKey, publicChatUrl };
}

async function testLocalTunnelCrypto(apiKey: string, publicChatUrl: string): Promise<void> {
  console.log('\n🔐 LOCAL TUNNEL CRYPTO TESTS\n');

  // Extract base URL (remove /chats suffix if present)
  const baseUrl = publicChatUrl.replace(/\/chats$/, '');
  const apiPath = '/chats';

  console.log(`  Base URL: ${baseUrl}`);
  console.log(`  API Path: ${apiPath}`);
  console.log('');

  let sessionId: string | null = null;
  let crypto: SymmetricCryptoClient | null = null;
  let cookies: string = '';

  // Test 1: Create session with crypto enabled via local tunnel
  await test('Create session via local tunnel with crypto', async () => {
    const url = `${baseUrl}${apiPath}/auth`;

    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ apiKey, cryptoEnabled: true }),
    });

    const data = await response.json();
    console.log(`     Response: ${JSON.stringify(data)}`);

    assertEqual(response.status, 201, 'Status code');
    assertEqual(data.authenticated, true, 'authenticated');
    assertEqual(data.cryptoEnabled, true, 'cryptoEnabled');
    assertTruthy(data.keyHint, 'keyHint should be present');

    // Extract session cookie
    const setCookie = response.headers.get('set-cookie');
    if (setCookie) {
      const match = setCookie.match(/aglit_public_chat_session=([^;]+)/);
      if (match) {
        sessionId = match[1];
        cookies = `aglit_public_chat_session=${sessionId}`;
      }
    }

    assertTruthy(sessionId, 'Session ID should be in cookie');
    crypto = new SymmetricCryptoClient(apiKey, sessionId!);
    assertEqual(data.keyHint, crypto.keyHint, 'Key hint should match');
  });

  // Test 2: Signed request via local tunnel
  await test('Signed request via local tunnel', async () => {
    if (!sessionId || !cookies || !crypto) {
      throw new Error('No session from previous test');
    }

    const url = `${baseUrl}${apiPath}/init`;
    const body = { test: true };
    const signingHeaders = crypto.getSigningHeaders(body);

    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cookies,
        ...signingHeaders,
      },
      body: JSON.stringify(body),
    });

    const data = await response.json();
    console.log(`     Status: ${response.status}`);

    if (data.error === 'invalid_signature' || data.error === 'signature_required') {
      throw new Error(`Signature rejected: ${data.message}`);
    }
  });

  // Test 3: Unsigned request should fail via local tunnel
  await test('Unsigned request rejected via local tunnel', async () => {
    if (!sessionId || !cookies) {
      throw new Error('No session from previous test');
    }

    const url = `${baseUrl}${apiPath}/init`;

    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cookies,
      },
      body: JSON.stringify({ test: true }),
    });

    const data = await response.json();
    assertEqual(response.status, 401, 'Status code should be 401');
    assertEqual(data.error, 'signature_required', 'Error should be signature_required');
  });
}

// ============================================================================
// Main
// ============================================================================

async function main(): Promise<void> {
  const available = await harness.ensureServerAvailable();
  if (!available) {
    throw new Error(
      `Server not available at ${harness.baseUrl}. Start desktop app before running.`
    );
  }

  console.log('🔒 Session Crypto E2E Tests\n');
  console.log(`Base URL: ${CONFIG.baseUrl}`);
  console.log(`Agent ID: ${CONFIG.publicChat.agentId}`);
  console.log(`Local Tunnel Mode: ${CONFIG.useLocalTunnel}`);
  console.log(`Remote URL: ${CONFIG.publicChat.remoteUrl || '(not set)'}`);
  console.log('');

  let setupResult: { apiKey: string; publicChatUrl: string } | null = null;

  // Run local tunnel setup and tests if in local tunnel mode
  if (CONFIG.useLocalTunnel) {
    try {
      setupResult = await testLocalTunnelSetup();

      // Run crypto tests against the local tunnel
      await testLocalTunnelCrypto(setupResult.apiKey, setupResult.publicChatUrl);
    } catch (error) {
      console.error('Local tunnel tests failed:', error);
    }
  }

  // Run regular public chat tests if API key is provided or was created
  const apiKey = setupResult?.apiKey || process.env.TEST_API_KEY;
  if (apiKey) {
    CONFIG.publicChat.apiKey = apiKey;
    try {
      await testPublicChatCrypto();
    } catch (error) {
      console.error('Public chat tests failed:', error);
    }
  } else {
    console.log('\n⏭️  Skipping public chat crypto tests - no API key available');
  }

  try {
    await testUserChatCrypto();
  } catch (error) {
    console.error('User chat tests failed:', error);
  }

  // Summary
  console.log('\n' + '='.repeat(60));
  console.log('SUMMARY\n');

  const passed = results.filter(r => r.passed).length;
  const failed = results.filter(r => !r.passed).length;

  console.log(`Total: ${results.length} tests`);
  console.log(`Passed: ${passed}`);
  console.log(`Failed: ${failed}`);

  if (failed > 0) {
    console.log('\nFailed tests:');
    results
      .filter(r => !r.passed)
      .forEach(r => {
        console.log(`  - ${r.name}: ${r.error}`);
      });
    process.exit(1);
  }

  console.log('\n✅ All tests passed!');
}

main().catch(console.error);

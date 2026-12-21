/**
 * Push Notification Worker - APNs Relay Service
 *
 * Receives push notification requests from desktop apps and forwards them to Apple's
 * Push Notification service (APNs) using HTTP/2 and JWT authentication.
 *
 * Required Cloudflare Secrets:
 * - APNS_KEY: The .p8 APNs authentication key contents
 * - APNS_KEY_ID: The Key ID from Apple Developer Console
 * - APNS_TEAM_ID: Your Apple Developer Team ID
 * - APPLE_BUNDLE_ID: Your app's bundle identifier (e.g., ai.aglit.mobile)
 * - APNS_USE_SANDBOX: "true" for development, "false" for production (optional, defaults to false)
 */

import { Hono } from 'hono';
import { getCachedAPNsProviderToken } from './apns-provider-token-cache';

interface Env {
  AGLIT_DEPLOYMENT_MODE?: string;
  APNS_KEY: string;
  APNS_KEY_ID: string;
  APNS_TEAM_ID: string;
  APPLE_BUNDLE_ID: string; // Consolidated - same as Sign In with Apple bundle ID
  APNS_USE_SANDBOX?: string;
  ENVIRONMENT?: string;
  AGLIT_DEV_APNS_URL?: string;
  AGLIT_DEV_APNS_TOKEN?: string;
  AGLIT_APNS_TRANSPORT?: Fetcher;
}

// Helper to get bundle ID from env
const getBundleId = (env: Env): string => env.APPLE_BUNDLE_ID || 'ai.aglit.mobile';

interface PushRelayRequest {
  deviceToken: string;
  title: string;
  body: string;
  data?: Record<string, unknown>;
  badge?: number;
  sound?: string;
}

const app = new Hono<{ Bindings: Env }>();

function requiresSandboxInDevelopment(env: Env): boolean {
  return env.ENVIRONMENT === 'development' && env.APNS_USE_SANDBOX !== 'true';
}

/**
 * Generate a JWT token for APNs authentication
 * Uses ES256 algorithm (ECDSA with P-256 and SHA-256)
 */
async function generateAPNsJWT(env: Env): Promise<string> {
  const header = {
    alg: 'ES256',
    kid: env.APNS_KEY_ID,
  };

  const now = Math.floor(Date.now() / 1000);
  const payload = {
    iss: env.APNS_TEAM_ID,
    iat: now,
  };

  // Base64url encode header and payload
  const encoder = new TextEncoder();
  const headerB64 = base64urlEncode(JSON.stringify(header));
  const payloadB64 = base64urlEncode(JSON.stringify(payload));
  const signatureInput = `${headerB64}.${payloadB64}`;

  // Import the private key
  const privateKey = await importAPNsKey(env.APNS_KEY);

  // Sign with ECDSA P-256 SHA-256
  const signature = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    privateKey,
    encoder.encode(signatureInput)
  );

  // Convert signature from DER to raw format and base64url encode
  const signatureB64 = base64urlEncode(new Uint8Array(signature));

  return `${signatureInput}.${signatureB64}`;
}

/**
 * Import APNs .p8 key (PKCS#8 PEM format) as CryptoKey
 */
async function importAPNsKey(pemKey: string): Promise<CryptoKey> {
  // Remove PEM headers and whitespace
  const pemContents = pemKey
    .replace(/-{5}BEGIN PRIVATE KEY-{5}/, '')
    .replace(/-{5}END PRIVATE KEY-{5}/, '')
    .replace(/\s/g, '');

  // Decode base64 to ArrayBuffer
  const binaryString = atob(pemContents);
  const bytes = new Uint8Array(binaryString.length);
  for (let i = 0; i < binaryString.length; i++) {
    bytes[i] = binaryString.charCodeAt(i);
  }

  // Import as ECDSA P-256 private key
  return crypto.subtle.importKey(
    'pkcs8',
    bytes.buffer,
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign']
  );
}

/**
 * Base64url encode (no padding, URL-safe)
 */
function base64urlEncode(input: string | Uint8Array): string {
  let base64: string;
  if (typeof input === 'string') {
    base64 = btoa(input);
  } else {
    let binary = '';
    for (let i = 0; i < input.length; i++) {
      binary += String.fromCharCode(input[i]);
    }
    base64 = btoa(binary);
  }
  return base64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '');
}

/**
 * Send a push notification via APNs
 */
async function sendAPNsNotification(
  env: Env,
  deviceToken: string,
  payload: object
): Promise<{ success: boolean; apnsId?: string; error?: string; statusCode?: number }> {
  if (requiresSandboxInDevelopment(env)) {
    return {
      success: false,
      error: 'APNS sandbox must be enabled in development',
      statusCode: 503,
    };
  }

  const useSandbox = env.APNS_USE_SANDBOX === 'true';
  const host = useSandbox ? 'api.sandbox.push.apple.com' : 'api.push.apple.com';
  const url = `https://${host}/3/device/${deviceToken}`;

  try {
    const jwt = await getCachedAPNsProviderToken(env, () => generateAPNsJWT(env));

    let transportUrl = url;
    const transportHeaders: Record<string, string> = {};
    if ((env.ENVIRONMENT === 'development' || env.AGLIT_DEPLOYMENT_MODE === 'self-hosted') && env.AGLIT_DEV_APNS_URL) {
      const bridge = new URL(env.AGLIT_DEV_APNS_URL);
      if (bridge.protocol !== 'http:' || bridge.hostname !== '127.0.0.1' ||
          bridge.pathname !== '/' || bridge.search || bridge.hash || bridge.username ||
          bridge.password || !env.AGLIT_DEV_APNS_TOKEN) throw new Error('Invalid local APNs transport');
      transportUrl = `${bridge.origin}/3/device/${deviceToken}`;
      transportHeaders['x-aglit-apns-transport'] = env.AGLIT_DEV_APNS_TOKEN;
    }
    const send = env.AGLIT_APNS_TRANSPORT?.fetch.bind(env.AGLIT_APNS_TRANSPORT) ?? fetch;
    const response = await send(transportUrl, {
      method: 'POST',
      headers: {
        ...transportHeaders,
        Authorization: `bearer ${jwt}`,
        'apns-topic': getBundleId(env),
        'apns-push-type': 'alert',
        'apns-priority': '10',
        'apns-expiration': '0',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });

    const apnsId = response.headers.get('apns-id') || undefined;

    if (response.ok) {
      return { success: true, apnsId, statusCode: response.status };
    }

    // Handle APNs error response
    let errorBody: { reason?: string } = {};
    try {
      errorBody = await response.json();
    } catch {
      // Ignore JSON parse errors
    }

    return {
      success: false,
      apnsId,
      error: errorBody.reason || `APNs returned ${response.status}`,
      statusCode: response.status,
    };
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Unknown error sending to APNs',
    };
  }
}

/**
 * POST /relay
 * Receive push notification request from desktop app and forward to APNs
 */
app.post('/relay', async c => {
  // Validate APNs configuration
  if (!c.env.APNS_KEY || !c.env.APNS_KEY_ID || !c.env.APNS_TEAM_ID || !c.env.APPLE_BUNDLE_ID) {
    console.error('[PushWorker] APNs not configured - missing secrets');
    return c.json(
      {
        success: false,
        error: 'APNs not configured on server',
      },
      503
    );
  }

  let request: PushRelayRequest;
  try {
    request = await c.req.json<PushRelayRequest>();
  } catch {
    return c.json({ success: false, error: 'Invalid JSON body' }, 400);
  }

  // Validate required fields
  if (typeof request.deviceToken !== 'string' || !request.deviceToken) {
    return c.json({ success: false, error: 'deviceToken is required' }, 400);
  }
  if (typeof request.title !== 'string' || !request.title ||
      typeof request.body !== 'string' || !request.body) {
    return c.json({ success: false, error: 'title and body are required' }, 400);
  }

  // Clean device token (remove spaces and angle brackets if present)
  const deviceToken = request.deviceToken.replace(/[<>\s]/g, '');

  // Build APNs payload
  // Older desktop senders may still use a whitespace-only private envelope.
  // Keep the APNs fallback generic when the iOS extension cannot replace it.
  const fallbackBody = request.body.trim() ? request.body : 'Open Aglit to view this notification.';
  const apnsPayload = {
    aps: {
      alert: {
        title: request.title,
        body: fallbackBody,
      },
      badge: request.badge,
      sound: request.sound || 'default',
      'mutable-content': 1,
      // Category for actionable notifications (enables action buttons)
      // Only set if category is provided in the request data
      ...(request.data?.category ? { category: request.data.category } : {}),
    },
    // Custom data for the app
    ...request.data,
  };

  console.log(`[PushWorker] Sending notification to device: ${deviceToken.substring(0, 8)}...`);

  const result = await sendAPNsNotification(c.env, deviceToken, apnsPayload);

  if (result.success) {
    console.log(`[PushWorker] Notification sent successfully, apns-id: ${result.apnsId}`);
    return c.json({
      success: true,
      apnsId: result.apnsId,
    });
  }

  console.error(`[PushWorker] Failed to send notification: ${result.error}`);

  // Map APNs errors to appropriate HTTP status codes
  let httpStatus: 400 | 403 | 410 | 500 = 500;
  if (result.statusCode === 400) httpStatus = 400; // Bad request (invalid token format)
  if (result.statusCode === 410) httpStatus = 410; // Gone (device token no longer valid)
  if (result.statusCode === 403) httpStatus = 403; // Forbidden (certificate/key issue)

  return c.json(
    {
      success: false,
      error: result.error,
      apnsId: result.apnsId,
    },
    httpStatus
  );
});

/**
 * GET /health
 * Health check endpoint
 */
app.get('/health', c => {
  const configured = !!(
    c.env.APNS_KEY &&
    c.env.APNS_KEY_ID &&
    c.env.APNS_TEAM_ID &&
    c.env.APPLE_BUNDLE_ID
  );

  return c.json({
    status: configured ? 'healthy' : 'unconfigured',
    configured,
    environment: c.env.APNS_USE_SANDBOX === 'true' ? 'sandbox' : 'production',
    timestamp: new Date().toISOString(),
  });
});

export default app;

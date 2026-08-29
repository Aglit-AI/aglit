import { Request, Response, NextFunction } from 'express';
import * as crypto from 'crypto';

// Configuration for CSRF protection
const CSRF_CONFIG = {
  cookieName: '_csrf',
  headerName: 'x-csrf-token',
  bodyField: '_csrf',
  secretLength: 32,
  tokenLength: 32,
  cookieOptions: {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'strict' as const,
    maxAge: 24 * 60 * 60 * 1000, // 24 hours
  }
};

// Store for session secrets (in production, use Redis or database)
const sessionSecrets = new Map<string, string>();

/**
 * Generate a cryptographically secure random string
 */
function generateSecureToken(length: number): string {
  return crypto.randomBytes(length).toString('hex');
}

/**
 * Get or create session secret for HMAC signing
 */
function getSessionSecret(req: Request): string {
  const sessionId = (req as any).sessionID || req.ip || 'default-session';

  if (!sessionSecrets.has(sessionId)) {
    sessionSecrets.set(sessionId, generateSecureToken(CSRF_CONFIG.secretLength));
  }

  return sessionSecrets.get(sessionId)!;
}

/**
 * Generate CSRF token using HMAC with session secret
 * Format: timestamp:random:hmac
 */
export function generateCSRFToken(req: Request): string {
  const secret = getSessionSecret(req);
  const timestamp = Date.now().toString();
  const randomPart = generateSecureToken(CSRF_CONFIG.tokenLength);

  // Create HMAC signature over timestamp and random part
  const hmac = crypto.createHmac('sha256', secret);
  hmac.update(`${timestamp}:${randomPart}`);
  const signature = hmac.digest('hex');

  return `${timestamp}:${randomPart}:${signature}`;
}

/**
 * Verify CSRF token by checking HMAC signature and timestamp
 */
export function verifyCSRFToken(req: Request, token: string): boolean {
  try {
    const secret = getSessionSecret(req);
    const parts = token.split(':');

    if (parts.length !== 3) {
      return false;
    }

    const [timestampStr, randomPart, providedSignature] = parts;
    const timestamp = parseInt(timestampStr, 10);

    // Check if timestamp is valid (not too old - 24 hours)
    const maxAge = 24 * 60 * 60 * 1000; // 24 hours in ms
    if (Date.now() - timestamp > maxAge) {
      return false;
    }

    // Verify HMAC signature
    const hmac = crypto.createHmac('sha256', secret);
    hmac.update(`${timestampStr}:${randomPart}`);
    const expectedSignature = hmac.digest('hex');

    // Use constant-time comparison to prevent timing attacks
    return crypto.timingSafeEqual(
      Buffer.from(providedSignature, 'hex'),
      Buffer.from(expectedSignature, 'hex')
    );
  } catch (error) {
    return false;
  }
}

/**
 * CSRF middleware that validates tokens for state-changing requests
 */
export function csrfMiddleware(req: Request, res: Response, next: NextFunction): void {
  // Skip CSRF for safe methods (GET, HEAD, OPTIONS)
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
    return next();
  }

  // Skip CSRF for health checks and other safe endpoints
  const exemptPaths = ['/health', '/csrf-token'];
  if (exemptPaths.some(path => req.path === path)) {
    return next();
  }

  // Extract token from header, body, or query
  const token =
    (req.headers[CSRF_CONFIG.headerName] as string) ||
    (req.body ? (req.body[CSRF_CONFIG.bodyField] as string) : undefined) ||
    (req.query ? (req.query[CSRF_CONFIG.bodyField] as string) : undefined);

  if (!token) {
    res.status(403).json({
      error: 'CSRF token missing',
      message: 'CSRF token is required for this request',
      code: 'CSRF_TOKEN_MISSING'
    });
    return;
  }

  if (!verifyCSRFToken(req, token)) {
    res.status(403).json({
      error: 'CSRF token invalid',
      message: 'Invalid or expired CSRF token',
      code: 'CSRF_TOKEN_INVALID'
    });
    return;
  }

  next();
}

/**
 * Middleware to set CSRF token cookie
 */
export function csrfCookieMiddleware(req: Request, res: Response, next: NextFunction): void {
  // Generate and set CSRF cookie if not present
  if (!req.cookies[CSRF_CONFIG.cookieName]) {
    const token = generateCSRFToken(req);
    res.cookie(CSRF_CONFIG.cookieName, token, CSRF_CONFIG.cookieOptions);
  }

  next();
}

/**
 * Route handler to provide CSRF tokens to frontend
 */
export function csrfTokenHandler(req: Request, res: Response): void {
  const token = generateCSRFToken(req);

  // Set the token in a cookie as well for double-submit pattern
  res.cookie(CSRF_CONFIG.cookieName, token, CSRF_CONFIG.cookieOptions);

  res.json({
    token,
    headerName: CSRF_CONFIG.headerName,
    cookieName: CSRF_CONFIG.cookieName,
    expiresIn: CSRF_CONFIG.cookieOptions.maxAge
  });
}

/**
 * Express middleware setup function
 */
export function setupCSRFMiddleware(app: any): void {
  // Add cookie parser if not already added
  if (!app._router || !app._router.stack.some((layer: any) =>
    layer.handle && layer.handle.name === 'cookieParser')) {
    const cookieParser = require('cookie-parser');
    app.use(cookieParser());
  }

  // Add CSRF cookie middleware globally
  app.use(csrfCookieMiddleware);

  // Add CSRF token endpoint
  app.get('/csrf-token', csrfTokenHandler);
}

// Clean up old session secrets periodically (basic memory management)
const sessionSecretCleanupTimer = setInterval(() => {
  if (sessionSecrets.size > 10000) {
    // Keep only the last 5000 secrets
    const entries = Array.from(sessionSecrets.entries());
    sessionSecrets.clear();
    entries.slice(-5000).forEach(([key, value]) => {
      sessionSecrets.set(key, value);
    });
  }
}, 60 * 60 * 1000); // Clean up every hour
// Maintenance must not own the process lifetime. In CLI/test contexts this module is imported
// transitively even though no HTTP server was started.
sessionSecretCleanupTimer.unref?.();

export { CSRF_CONFIG };

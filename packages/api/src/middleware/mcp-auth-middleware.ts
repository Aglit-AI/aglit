import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { OAuthManager } from '../tools/auth/oauth-manager';

// Extended request interface to include auth data
export interface AuthenticatedRequest extends Request {
  user?: {
    id: string;
    email?: string;
    provider: string;
    permissions: string[];
  };
  agentId?: string;
  rateLimitKey?: string;
}

export interface MCPAuthConfig {
  jwtSecret: string;
  sessionTimeout: number; // in seconds
  enableRateLimit: boolean;
  rateLimit: {
    windowMs: number;
    maxRequests: number;
  };
  allowedOrigins: string[];
  requireAuth: boolean;
  bypassAuthForLocalhost?: boolean;
}

// Default configuration
const DEFAULT_CONFIG: MCPAuthConfig = {
  jwtSecret: process.env.MCP_JWT_SECRET || 'default-mcp-secret-change-me',
  sessionTimeout: 24 * 60 * 60, // 24 hours
  enableRateLimit: true,
  rateLimit: {
    windowMs: 15 * 60 * 1000, // 15 minutes
    maxRequests: 100 // per window
  },
  allowedOrigins: [
    'https://claude.ai',
    'http://localhost:3000',
    'http://localhost:5173'
  ],
  requireAuth: true,
  bypassAuthForLocalhost: process.env.NODE_ENV === 'development'
};

// Rate limiting store (in-memory, consider Redis for production)
const rateLimitStore = new Map<string, {
  count: number;
  resetTime: number;
}>();

/**
 * MCP Authentication Middleware
 * Provides OAuth-based authentication for external MCP access
 */
export class MCPAuthMiddleware {
  private config: MCPAuthConfig;
  private oauthManager: OAuthManager;

  constructor(oauthManager: OAuthManager, config?: Partial<MCPAuthConfig>) {
    this.oauthManager = oauthManager;
    this.config = { ...DEFAULT_CONFIG, ...config };

    // Clean up rate limit store periodically
    setInterval(() => this.cleanupRateLimit(), 5 * 60 * 1000); // every 5 minutes
  }

  /**
   * Main authentication middleware
   */
  authenticate = async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      // Extract agent ID from path
      const agentId = req.params.agentId;
      if (!agentId) {
        return res.status(400).json({
          error: 'Missing Agent ID',
          message: 'Agent ID is required in the request path'
        });
      }
      req.agentId = agentId;

      // CORS handling
      this.handleCORS(req, res);

      // Check if authentication is required
      if (!this.config.requireAuth || this.shouldBypassAuth(req)) {
        console.log(`🔓 [MCP-AUTH] Bypassing auth for ${req.ip} (${req.method} ${req.path})`);
        return next();
      }

      // Rate limiting check
      if (this.config.enableRateLimit && !this.checkRateLimit(req)) {
        return res.status(429).json({
          error: 'Rate Limit Exceeded',
          message: 'Too many requests. Please try again later.',
          retryAfter: Math.ceil(this.config.rateLimit.windowMs / 1000)
        });
      }

      // Authentication check
      const authResult = await this.validateAuthentication(req);
      if (!authResult.valid) {
        return this.handleAuthenticationError(res, authResult.error);
      }

      req.user = authResult.user;
      console.log(`✅ [MCP-AUTH] Authenticated user ${req.user?.id} for agent ${agentId}`);

      next();
    } catch (error) {
      console.error('❌ [MCP-AUTH] Authentication error:', error);
      res.status(500).json({
        error: 'Authentication Failed',
        message: 'Internal authentication error'
      });
    }
  };

  /**
   * Check if authentication should be bypassed
   */
  private shouldBypassAuth(req: AuthenticatedRequest): boolean {
    if (!this.config.bypassAuthForLocalhost) {
      return false;
    }

    const clientIP = req.ip || req.connection.remoteAddress || '';
    const isLocalhost = clientIP === '127.0.0.1' ||
                       clientIP === '::1' ||
                       clientIP.includes('127.0.0.1') ||
                       clientIP.includes('localhost');

    return isLocalhost;
  }

  /**
   * Handle CORS for external MCP access
   */
  private handleCORS(req: AuthenticatedRequest, res: Response): void {
    const origin = req.get('Origin');

    if (origin && this.config.allowedOrigins.includes(origin)) {
      res.header('Access-Control-Allow-Origin', origin);
    }

    res.header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.header('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-API-Key');
    res.header('Access-Control-Allow-Credentials', 'true');

    if (req.method === 'OPTIONS') {
      res.status(200).end();
      return;
    }
  }

  /**
   * Rate limiting check
   */
  private checkRateLimit(req: AuthenticatedRequest): boolean {
    const key = this.getRateLimitKey(req);
    const now = Date.now();
    const window = this.config.rateLimit.windowMs;

    const entry = rateLimitStore.get(key);

    if (!entry || now > entry.resetTime) {
      // New window or expired entry
      rateLimitStore.set(key, {
        count: 1,
        resetTime: now + window
      });
      return true;
    }

    if (entry.count >= this.config.rateLimit.maxRequests) {
      return false; // Rate limit exceeded
    }

    entry.count++;
    return true;
  }

  /**
   * Get rate limiting key for request
   */
  private getRateLimitKey(req: AuthenticatedRequest): string {
    const ip = req.ip || req.connection.remoteAddress || 'unknown';
    const agentId = req.agentId || 'unknown';
    return `${ip}:${agentId}`;
  }

  /**
   * Clean up expired rate limit entries
   */
  private cleanupRateLimit(): void {
    const now = Date.now();
    for (const [key, entry] of rateLimitStore.entries()) {
      if (now > entry.resetTime) {
        rateLimitStore.delete(key);
      }
    }
  }

  /**
   * Validate authentication token or session
   */
  private async validateAuthentication(req: AuthenticatedRequest): Promise<{
    valid: boolean;
    user?: any;
    error?: string;
  }> {
    // Try JWT token first
    const authHeader = req.get('Authorization');
    if (authHeader && authHeader.startsWith('Bearer ')) {
      const token = authHeader.substring(7);
      try {
        const decoded = jwt.verify(token, this.config.jwtSecret) as any;
        return {
          valid: true,
          user: {
            id: decoded.sub || decoded.id,
            email: decoded.email,
            provider: decoded.provider || 'jwt',
            permissions: decoded.permissions || []
          }
        };
      } catch (error) {
        return { valid: false, error: 'Invalid JWT token' };
      }
    }

    // Try API key authentication
    const apiKey = req.get('X-API-Key');
    if (apiKey) {
      // TODO: Implement API key validation
      return { valid: false, error: 'API key authentication not implemented' };
    }

    // Try session-based authentication
    const sessionToken = req.cookies?.['mcp-session'];
    if (sessionToken) {
      try {
        const decoded = jwt.verify(sessionToken, this.config.jwtSecret) as any;
        return {
          valid: true,
          user: {
            id: decoded.sub || decoded.id,
            email: decoded.email,
            provider: decoded.provider || 'session',
            permissions: decoded.permissions || []
          }
        };
      } catch (error) {
        return { valid: false, error: 'Invalid session token' };
      }
    }

    return { valid: false, error: 'No authentication provided' };
  }

  /**
   * Handle authentication errors with appropriate responses
   */
  private handleAuthenticationError(res: Response, error?: string): void {
    const isAPIRequest = res.req.get('Accept')?.includes('application/json');

    if (isAPIRequest) {
      res.status(401).json({
        error: 'Authentication Required',
        message: error || 'Please authenticate to access this resource',
        authUrl: '/auth/login?redirect=' + encodeURIComponent(res.req.originalUrl)
      });
    } else {
      // Redirect to login for browser requests
      const redirectUrl = encodeURIComponent(res.req.originalUrl);
      res.redirect(302, `/auth/login?redirect=${redirectUrl}`);
    }
  }

  /**
   * Generate JWT token for authenticated user
   */
  generateToken(user: { id: string; email?: string; provider: string; permissions?: string[] }): string {
    return jwt.sign(
      {
        sub: user.id,
        email: user.email,
        provider: user.provider,
        permissions: user.permissions || [],
        iat: Math.floor(Date.now() / 1000),
        exp: Math.floor(Date.now() / 1000) + this.config.sessionTimeout
      },
      this.config.jwtSecret
    );
  }

  /**
   * Agent-specific authorization middleware
   */
  authorizeAgent = (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    if (!this.config.requireAuth || this.shouldBypassAuth(req)) {
      return next();
    }

    const { agentId } = req.params;
    const user = req.user;

    if (!user) {
      return res.status(401).json({
        error: 'Unauthorized',
        message: 'Authentication required'
      });
    }

    // Check if user has access to this agent
    // TODO: Implement agent-specific permissions
    console.log(`🔍 [MCP-AUTH] Checking agent access for user ${user.id} -> agent ${agentId}`);

    next();
  };

  /**
   * Get authentication statistics
   */
  getStats() {
    return {
      rateLimitEntries: rateLimitStore.size,
      config: {
        requireAuth: this.config.requireAuth,
        enableRateLimit: this.config.enableRateLimit,
        sessionTimeout: this.config.sessionTimeout,
        maxRequests: this.config.rateLimit.maxRequests,
        windowMs: this.config.rateLimit.windowMs
      }
    };
  }
}

/**
 * Create MCP authentication middleware instance
 */
export function createMCPAuthMiddleware(
  oauthManager: OAuthManager,
  config?: Partial<MCPAuthConfig>
): MCPAuthMiddleware {
  return new MCPAuthMiddleware(oauthManager, config);
}
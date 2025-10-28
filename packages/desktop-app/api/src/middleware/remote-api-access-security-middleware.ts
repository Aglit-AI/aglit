import { NextFunction, Response } from 'express';
import { container } from 'tsyringe';
import { AgentManagementService } from '../services/agent/agent-management-service.js';
import { ApiKeyService } from '../services/auth/api-key-service.js';
import {
  PUBLIC_CHAT_SESSION_COOKIE,
  PUBLIC_CHAT_SESSION_TTL_MS,
  RemoteAccessService,
} from '../services/remote/remote-access-service.js';
import { SystemSettingsService } from '../services/system-settings-service.js';
import { UserInformationService } from '../services/user/user-information-service.js';
import { getResolvedAgentId, SubdomainRequest } from './subdomain-resolver-middleware.js';

/**
 * Security options for remote access endpoints
 */
export interface RemoteAccessSecurityOptions {
  /** Which remote access type is required */
  requiredType: 'mcp' | 'public-chat' | 'user-chat' | 'chat' | 'either';
  /** Whether API key authentication is required */
  requireApiKey?: boolean;
  /** Whether to allow access if no API key is provided (for chat login page) */
  allowNoApiKey?: boolean;
  /** Whether bearer tokens may be accepted instead of an API key */
  allowBearerToken?: boolean;
  /** Whether remote user requests are permitted */
  allowRemoteUser?: boolean;
  /** Whether a remote user context is required */
  requireRemoteUser?: boolean;
}

/**
 * Extended request with agent information
 */
export interface RemoteAccessRequest extends SubdomainRequest {
  agentId?: string;
  agent?: any;
  remoteUser?: {
    email: string;
    id?: string;
  };
}

/**
 * Agent config cache to reduce database load
 * TTL: 30 seconds (balance between performance and security)
 */
interface CachedAgentConfig {
  agent: any;
  timestamp: number;
}

const agentConfigCache = new Map<string, CachedAgentConfig>();
const CACHE_TTL_MS = 30 * 1000; // 30 seconds

const PUBLIC_CHAT_COOKIE_OPTIONS = {
  httpOnly: true,
  secure: true,
  sameSite: 'strict' as const,
  path: '/',
};

interface TokenVerificationCacheEntry {
  email: string;
  id?: string;
  expiresAt: number;
}

const tokenVerificationCache = new Map<string, TokenVerificationCacheEntry>();
const TOKEN_CACHE_TTL_MS = 60 * 1000; // 1 minute cache to limit Google tokeninfo usage

const REMOTE_USER_EMAIL_HEADERS = [
  'cf-access-authenticated-user-email',
  'x-cloudflare-oauth-email',
  'x-aglit-user-email',
];

const REMOTE_USER_TOKEN_HEADERS = ['x-aglit-user-token', 'x-aglit-authorization', 'authorization'];
const REMOTE_USER_TOKEN_COOKIES = ['aglit_access_token'];

const BEARER_PREFIX = 'bearer ';

function normalizeHeaderValue(value?: string | string[]): string | null {
  if (!value) {
    return null;
  }
  if (Array.isArray(value)) {
    return value.length > 0 ? normalizeHeaderValue(value[0]) : null;
  }
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function extractRemoteUserEmail(req: SubdomainRequest): string | null {
  for (const header of REMOTE_USER_EMAIL_HEADERS) {
    const raw = normalizeHeaderValue(req.headers?.[header]);
    if (raw) {
      return raw.toLowerCase();
    }
  }
  return null;
}

function extractBearerToken(value: string | null): string | null {
  if (!value) {
    return null;
  }
  if (value.toLowerCase().startsWith(BEARER_PREFIX)) {
    return value.slice(BEARER_PREFIX.length).trim();
  }
  return null;
}

function extractRemoteUserToken(req: SubdomainRequest): string | null {
  for (const header of REMOTE_USER_TOKEN_HEADERS) {
    const value = normalizeHeaderValue(req.headers?.[header]);
    if (!value) {
      continue;
    }
    if (header === 'authorization' || header === 'x-aglit-authorization') {
      const bearerToken = extractBearerToken(value);
      if (bearerToken) {
        return bearerToken;
      }
    } else if (value) {
      return value;
    }
  }
  const cookies = (req as any).cookies as Record<string, string | undefined> | undefined;
  if (cookies) {
    for (const name of REMOTE_USER_TOKEN_COOKIES) {
      const cookieValue = typeof cookies[name] === 'string' ? cookies[name]?.trim() : null;
      if (cookieValue) {
        return cookieValue;
      }
    }
  }
  return null;
}

async function verifyGoogleAccessToken(
  accessToken: string
): Promise<{ email: string; id?: string } | null> {
  const cached = tokenVerificationCache.get(accessToken);
  const now = Date.now();
  if (cached && cached.expiresAt > now) {
    return { email: cached.email, id: cached.id };
  }

  try {
    const response = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    });

    if (!response.ok) {
      console.warn(
        '🚫 [RemoteAccessSec] Failed Google token verification:',
        response.status,
        response.statusText
      );
      return null;
    }

    const data = (await response.json()) as { email?: string; sub?: string; id?: string };
    if (!data?.email) {
      return null;
    }

    const entry: TokenVerificationCacheEntry = {
      email: data.email.toLowerCase(),
      id: data.sub || data.id,
      expiresAt: now + TOKEN_CACHE_TTL_MS,
    };
    tokenVerificationCache.set(accessToken, entry);
    return { email: entry.email, id: entry.id };
  } catch (error) {
    console.error('❌ [RemoteAccessSec] Error verifying Google access token:', error);
    return null;
  }
}

/**
 * Get agent config with caching
 */
async function getCachedAgentConfig(agentId: string): Promise<any> {
  const cached = agentConfigCache.get(agentId);
  const now = Date.now();

  // Return cached if still valid
  if (cached && now - cached.timestamp < CACHE_TTL_MS) {
    return cached.agent;
  }

  // Fetch fresh config
  const agentService = container.resolve<AgentManagementService>('AgentManagementService');
  const agent = await agentService.getAgent(agentId);

  // Update cache
  if (agent) {
    agentConfigCache.set(agentId, { agent, timestamp: now });
  } else {
    // Remove from cache if agent no longer exists
    agentConfigCache.delete(agentId);
  }

  return agent;
}

/**
 * Clear cached agent config (call when agent is updated)
 */
export function clearAgentConfigCache(agentId: string): void {
  agentConfigCache.delete(agentId);
}

/**
 * Clear all cached agent configs
 */
export function clearAllAgentConfigCache(): void {
  agentConfigCache.clear();
}

/**
 * Unified security middleware for remote access endpoints (MCP + Chat)
 *
 * Enforces:
 * 1. Agent resolution from subdomain
 * 2. Agent existence validation
 * 3. Runtime flag validation (remoteMcpEnabled/remotePublicChatEnabled)
 * 4. API key authentication (if required)
 *
 * Security guarantees:
 * - Defense in depth: multiple validation layers
 * - Runtime enforcement: checks flags on every request (not just at setup)
 * - Consistent implementation: same logic for MCP and Chat
 * - Audit logging: all security events logged
 */
export function createRemoteAccessSecurityMiddleware(options: RemoteAccessSecurityOptions) {
  return async (req: RemoteAccessRequest, res: Response, next: NextFunction) => {
    const requestId = (req as any).requestId || Math.random().toString(36).substr(2, 9);
    const startTime = Date.now();
    const originalUrl = (req as any).originalUrl || req.url || req.path || '';
    console.log(
      `🔎 [RemoteAccessSec] [${requestId}] Begin ${options.requiredType} security for ${req.method} ${originalUrl}`
    );
    const requireApiKey = options.requireApiKey === true;
    const allowNoApiKey = options.allowNoApiKey === true;
    const allowBearerToken = options.allowBearerToken === true;
    const allowRemoteUser =
      options.allowRemoteUser !== undefined
        ? options.allowRemoteUser
        : options.requiredType !== 'public-chat';
    const requireRemoteUser =
      options.requireRemoteUser !== undefined
        ? options.requireRemoteUser
        : options.requiredType === 'user-chat';
    const requiredType = options.requiredType;

    try {
      // Step 1: Resolve agent from subdomain
      let agentId: string;
      try {
        agentId = await getResolvedAgentId(req);
      } catch (resolveError) {
        console.error(
          `❌ [RemoteAccessSec] [${requestId}] Failed to resolve agent from subdomain:`,
          resolveError
        );
        return res.status(400).json({
          error: 'Bad Request',
          message: 'Could not determine agent from subdomain',
          code: 'SUBDOMAIN_RESOLUTION_FAILED',
        });
      }

      // Step 2: Get agent config (with caching)
      const agent = await getCachedAgentConfig(agentId);

      if (!agent) {
        console.warn(`⚠️ [RemoteAccessSec] [${requestId}] Agent not found: ${agentId}`);
        return res.status(404).json({
          error: 'Not Found',
          message: 'Agent not found',
          code: 'AGENT_NOT_FOUND',
        });
      }

      // Step 3: Runtime flag validation (CRITICAL SECURITY CHECK)
      let isAuthorized = false;

      if (requiredType === 'mcp') {
        isAuthorized = agent.remoteMcpEnabled === true;
        if (!isAuthorized) {
          console.warn(
            `🚫 [RemoteAccessSec] [${requestId}] Remote MCP not enabled for agent: ${agentId}`
          );
          return res.status(403).json({
            error: 'Forbidden',
            message: 'Remote MCP access is not enabled for this agent',
            code: 'REMOTE_MCP_DISABLED',
          });
        }
      } else if (
        requiredType === 'public-chat' ||
        requiredType === 'user-chat' ||
        requiredType === 'chat'
      ) {
        const hasPublicChat = agent.remotePublicChatEnabled === true;
        let hasUserChat = false;

        // For user-chat, check the system-level enableAnywhereAccess setting
        if (requiredType === 'user-chat' || requiredType === 'chat') {
          const remoteUserEmail = extractRemoteUserEmail(req);
          if (remoteUserEmail) {
            try {
              const systemSettingsService = container.resolve(SystemSettingsService);
              hasUserChat = await systemSettingsService.isAnywhereAccessEnabled();
              console.log(
                `✅ [RemoteAccessSec] [${requestId}] System-level anywhere access check for ${remoteUserEmail}: ${hasUserChat}`
              );
            } catch (lookupError) {
              console.warn(
                `⚠️ [RemoteAccessSec] [${requestId}] Failed to check system anywhere access for ${remoteUserEmail}:`,
                lookupError
              );
            }
          }
        }

        let message = 'Remote chat access is not enabled for this agent';
        let code = 'REMOTE_CHAT_DISABLED';

        if (requiredType === 'public-chat') {
          isAuthorized = hasPublicChat;
          message = 'Remote remote chat access is not enabled for this agent';
          code = 'REMOTE_PUBLIC_CHAT_DISABLED';
        } else if (requiredType === 'user-chat') {
          isAuthorized = hasUserChat;
          message = 'Anywhere access is not enabled for your account';
          code = 'REMOTE_USER_CHAT_DISABLED';
        } else {
          isAuthorized = hasPublicChat || hasUserChat;
        }

        if (!isAuthorized && process.env.AGLIT_ALLOW_LOCAL_REMOTE_CHAT === '1') {
          const hostHeader = req.get('Host') || '';
          const host = hostHeader.split(':')[0]?.toLowerCase() ?? '';
          const isLocalHost = host === 'localhost' || host === '127.0.0.1' || host === '::1';
          if (isLocalHost) {
            console.warn(
              `⚠️ [RemoteAccessSec] [${requestId}] Bypassing remote chat security checks for local host ${host} (AGLIT_ALLOW_LOCAL_REMOTE_CHAT=1)`
            );
            isAuthorized = true;
          }
        }

        if (!isAuthorized) {
          console.warn(
            `🚫 [RemoteAccessSec] [${requestId}] Remote chat not enabled (public=${hasPublicChat}, userAnywhereAccess=${hasUserChat}, requiredType=${requiredType})`
          );
          return res.status(403).json({
            error: 'Forbidden',
            message,
            code,
          });
        }
      } else if (requiredType === 'either') {
        const hasPublicChat = agent.remotePublicChatEnabled === true;
        const mcpAuthorized = agent.remoteMcpEnabled === true;
        let hasUserChat = false;

        // Check user-level anywhere access
        const remoteUserEmail = extractRemoteUserEmail(req);
        if (remoteUserEmail) {
          try {
            const userService = container.resolve<UserInformationService>('UserInformationService');
            const user = await userService.getUserByEmail(remoteUserEmail);
            hasUserChat = user?.enableAnywhereAccess === true;
          } catch (lookupError) {
            console.warn(
              `⚠️ [RemoteAccessSec] [${requestId}] Failed to check user anywhere access for ${remoteUserEmail}:`,
              lookupError
            );
          }
        }

        isAuthorized = mcpAuthorized || hasPublicChat || hasUserChat;
        if (!isAuthorized) {
          console.warn(
            `🚫 [RemoteAccessSec] [${requestId}] Remote access not enabled (mcp=${mcpAuthorized}, public=${hasPublicChat}, userAnywhereAccess=${hasUserChat})`
          );
          return res.status(403).json({
            error: 'Forbidden',
            message: 'Remote access is not enabled for this agent',
            code: 'REMOTE_ACCESS_DISABLED',
          });
        }
      }

      const remoteUserEmail = extractRemoteUserEmail(req);
      if (remoteUserEmail) {
        if (!allowRemoteUser) {
          console.warn(
            `🚫 [RemoteAccessSec] [${requestId}] Remote user access not permitted for this endpoint (agent: ${agentId})`
          );
          return res.status(403).json({
            error: 'Forbidden',
            message: 'Remote user access is not permitted for this endpoint',
            code: 'REMOTE_USER_NOT_ALLOWED',
          });
        }

        const token = extractRemoteUserToken(req);
        if (!token) {
          console.warn(
            `🚫 [RemoteAccessSec] [${requestId}] Missing OAuth token for remote user request on agent: ${agentId}`
          );
          return res.status(401).json({
            error: 'Unauthorized',
            message: 'Google OAuth token is required for remote user access',
            code: 'REMOTE_USER_TOKEN_REQUIRED',
          });
        }

        const verifyStart = Date.now();
        console.log(
          `🔐 [RemoteAccessSec] [${requestId}] Verifying remote user token for ${remoteUserEmail} on agent ${agentId}`
        );
        const verifiedUser = await verifyGoogleAccessToken(token);
        console.log(
          `🔐 [RemoteAccessSec] [${requestId}] Remote user token ${
            verifiedUser ? 'verified' : 'invalid'
          } in ${Date.now() - verifyStart}ms for agent ${agentId}`
        );
        if (!verifiedUser) {
          console.warn(
            `🚫 [RemoteAccessSec] [${requestId}] Invalid Google OAuth token for remote user request on agent: ${agentId}`
          );
          return res.status(401).json({
            error: 'Unauthorized',
            message: 'Invalid or expired Google OAuth token',
            code: 'REMOTE_USER_TOKEN_INVALID',
          });
        }

        if (verifiedUser.email !== remoteUserEmail) {
          console.warn(
            `🚫 [RemoteAccessSec] [${requestId}] Token/email mismatch for remote user request. Token email: ${verifiedUser.email}, header email: ${remoteUserEmail}`
          );
          return res.status(403).json({
            error: 'Forbidden',
            message: 'Authenticated token does not match requested user',
            code: 'REMOTE_USER_EMAIL_MISMATCH',
          });
        }

        req.remoteUser = {
          email: verifiedUser.email,
          id: verifiedUser.id,
        };

        // Remove sensitive token header before downstream handlers
        const mutableHeaders = req.headers as Record<string, unknown>;
        delete mutableHeaders['x-aglit-user-token'];
      } else if (requireRemoteUser) {
        console.warn(
          `🚫 [RemoteAccessSec] [${requestId}] Remote user authentication required but not provided for agent: ${agentId}`
        );
        return res.status(401).json({
          error: 'Unauthorized',
          message: 'Remote user authentication is required for this endpoint',
          code: 'REMOTE_USER_REQUIRED',
        });
      }

      // Step 4: API key authentication (if required)
      const authHeader =
        typeof req.headers.authorization === 'string' ? req.headers.authorization : undefined;
      const hasBearerToken = Boolean(authHeader && authHeader.startsWith('Bearer '));

      if (requireApiKey) {
        const apiKey = req.headers['x-api-key'] as string | undefined;

        if (!apiKey) {
          if (hasBearerToken && allowBearerToken) {
            console.log(
              `🔑 [RemoteAccessSec] [${requestId}] Bearer token accepted for agent: ${agentId}`
            );
          } else if (allowNoApiKey) {
            console.log(
              `🔓 [RemoteAccessSec] [${requestId}] Proceeding without API key (allowNoApiKey=true)`
            );
          } else {
            console.warn(
              `🚫 [RemoteAccessSec] [${requestId}] Missing API key for agent: ${agentId}`
            );
            return res.status(401).json({
              error: 'Unauthorized',
              message: 'API key is required. Please provide an x-api-key header.',
              code: 'API_KEY_REQUIRED',
            });
          }
        } else {
          if (hasBearerToken && !allowBearerToken) {
            console.warn(
              `🚫 [RemoteAccessSec] [${requestId}] Bearer tokens are not permitted for agent: ${agentId}`
            );
            return res.status(401).json({
              error: 'Unauthorized',
              message: 'Bearer tokens are not accepted for this endpoint.',
              code: 'BEARER_TOKEN_NOT_ALLOWED',
            });
          }

          const apiKeyService = container.resolve<ApiKeyService>('ApiKeyService');
          const isValid = await apiKeyService.validateApiKey(agentId, apiKey);

          if (!isValid) {
            console.warn(
              `🚫 [RemoteAccessSec] [${requestId}] Invalid API key for agent: ${agentId}`
            );
            return res.status(401).json({
              error: 'Unauthorized',
              message: 'Invalid API key',
              code: 'INVALID_API_KEY',
            });
          }

          console.log(
            `✅ [RemoteAccessSec] [${requestId}] API key validated for agent: ${agentId}`
          );
        }
      } else if (hasBearerToken && !allowBearerToken) {
        console.warn(
          `🚫 [RemoteAccessSec] [${requestId}] Bearer tokens are not permitted for agent: ${agentId}`
        );
        return res.status(401).json({
          error: 'Unauthorized',
          message: 'Bearer tokens are not accepted for this endpoint.',
          code: 'BEARER_TOKEN_NOT_ALLOWED',
        });
      }

      // Step 5: Attach agent info to request and proceed
      req.agentId = agentId;
      req.agent = agent;

      const duration = Date.now() - startTime;
      console.log(
        `✅ [RemoteAccessSec] [${requestId}] Security checks passed for ${agentId} (${options.requiredType}) in ${duration}ms`
      );

      next();
    } catch (error) {
      const duration = Date.now() - startTime;
      console.error(
        `❌ [RemoteAccessSec] [${requestId}] Security middleware error after ${duration}ms:`,
        error
      );
      return res.status(500).json({
        error: 'Internal Server Error',
        message: 'Security validation failed',
        code: 'SECURITY_VALIDATION_ERROR',
      });
    }
  };
}

/**
 * Convenience middleware factories for common use cases
 */

/** Security middleware for MCP endpoints (requires API key) */
export const mcpSecurity = createRemoteAccessSecurityMiddleware({
  requiredType: 'mcp',
  requireApiKey: true,
});

/** Security middleware for Chat endpoints (API key optional - validated in handler) */
export const chatSecurity = createRemoteAccessSecurityMiddleware({
  requiredType: 'chat',
  requireApiKey: false,
  allowNoApiKey: true,
  allowBearerToken: true,
  allowRemoteUser: true,
});

/** Security middleware for remote chat endpoints (no remote-user shortcuts) */
export const publicChatSecurity = createRemoteAccessSecurityMiddleware({
  requiredType: 'public-chat',
  requireApiKey: false,
  allowNoApiKey: true,
  allowBearerToken: false,
  allowRemoteUser: false,
});

/** Security middleware for remote user chat endpoints */
export const userChatSecurity = createRemoteAccessSecurityMiddleware({
  requiredType: 'user-chat',
  requireApiKey: false,
  allowNoApiKey: true,
  allowBearerToken: true,
  allowRemoteUser: true,
  requireRemoteUser: true,
});

/** Security middleware for Chat API endpoints (requires API key) */
export const chatApiSecurity = createRemoteAccessSecurityMiddleware({
  requiredType: 'chat',
  requireApiKey: true,
  allowRemoteUser: false,
});

/** Security middleware that accepts either MCP or Chat access */
export const eitherAccessSecurity = createRemoteAccessSecurityMiddleware({
  requiredType: 'either',
  requireApiKey: true,
});

import { NextFunction, Response } from 'express';
import { RemoteClientSession } from '@aglit-ai/types';
import { container } from 'tsyringe';
import { AgentManagementService } from '../services/agent/agent-management-service.js';
import { ApiKeyService } from '../services/auth/api-key-service.js';
import { SystemSettingsService } from '../services/system-settings-service.js';
import { getResolvedAgentId, SubdomainRequest } from './subdomain-resolver-middleware.js';

/**
 * Supported security modes for remote access endpoints.
 * Each mode enforces a distinct authentication flow.
 */
export type RemoteAccessSecurityMode = 'mcp-oauth' | 'remote-chat' | 'user-chat';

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
  remoteSession?: RemoteClientSession | null;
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
export function createRemoteAccessSecurityMiddleware(mode: RemoteAccessSecurityMode) {
  return async (req: RemoteAccessRequest, res: Response, next: NextFunction) => {
    const requestId = (req as any).requestId || Math.random().toString(36).substr(2, 9);
    const startTime = Date.now();
    const originalUrl = (req as any).originalUrl || req.url || req.path || '';
    console.log(
      `🔎 [RemoteAccessSec] [${requestId}] Begin ${mode} security for ${req.method} ${originalUrl}`
    );

    const requiredType: 'mcp' | 'public-chat' | 'user-chat' =
      mode === 'mcp-oauth' ? 'mcp' : mode === 'remote-chat' ? 'public-chat' : 'user-chat';

    const requireApiKey = mode === 'remote-chat' ? false : false;
    const allowNoApiKey = mode === 'mcp-oauth' || mode === 'remote-chat' || mode === 'user-chat';
    const allowBearerToken = mode !== 'remote-chat';
    const allowRemoteUser = mode === 'user-chat';
    const requireRemoteUser = mode === 'user-chat';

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
      } else if (requiredType === 'public-chat' || requiredType === 'user-chat') {
        const hasPublicChat = agent.remotePublicChatEnabled === true;
        let hasUserChat = false;

        // For user-chat, check the system-level enableAnywhereAccess setting
        if (requiredType === 'user-chat') {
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
      }

      const remoteUserEmail = extractRemoteUserEmail(req);
      const hostHeader = req.get('Host') || '';
      const host = hostHeader.split(':')[0]?.toLowerCase() ?? '';
      const isLocalHost =
        process.env.AGLIT_ALLOW_LOCAL_REMOTE_CHAT === '1' &&
        (host === 'localhost' || host === '127.0.0.1' || host === '::1');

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

        // Prefer bearer/OAuth token if present; otherwise require a valid remote session token
        const token = extractRemoteUserToken(req);
        const remoteSessionToken =
          (req.headers?.['x-aglit-remote-session'] as string | undefined)?.trim() ||
          ((req as any)?.cookies?.['aglit_remote_session'] as string | undefined)?.trim();

        if (token) {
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
        } else if (remoteSessionToken) {
          // Allow established remote session (issued by desktop) without Google verification
          req.remoteUser = { email: remoteUserEmail };
        } else {
          if (isLocalHost) {
            console.warn(
              `⚠️ [RemoteAccessSec] [${requestId}] Bypassing remote user token requirement for local host ${host} (AGLIT_ALLOW_LOCAL_REMOTE_CHAT=1)`
            );
            req.remoteUser = { email: remoteUserEmail };
          } else {
            console.warn(
              `🚫 [RemoteAccessSec] [${requestId}] Missing remote session or OAuth token for remote user request on agent: ${agentId}`
            );
            return res.status(401).json({
              error: 'Unauthorized',
              message: 'Remote user authentication is required for this endpoint',
              code: 'REMOTE_USER_REQUIRED',
            });
          }
        }
      } else if (requireRemoteUser) {
        if (isLocalHost) {
          console.warn(
            `⚠️ [RemoteAccessSec] [${requestId}] Bypassing remote user requirement for local host ${host} (AGLIT_ALLOW_LOCAL_REMOTE_CHAT=1)`
          );
          req.remoteUser = { email: 'local-dev@localhost' };
        } else {
          console.warn(
            `🚫 [RemoteAccessSec] [${requestId}] Remote user authentication required but not provided for agent: ${agentId}`
          );
          return res.status(401).json({
            error: 'Unauthorized',
            message: 'Remote user authentication is required for this endpoint',
            code: 'REMOTE_USER_REQUIRED',
          });
        }
      }

      // Step 4: API key authentication (if required)
      const apiKey = normalizeHeaderValue(
        req.headers?.['x-api-key'] as string | string[] | undefined
      );

      const authHeader = normalizeHeaderValue(
        req.headers?.authorization as string | string[] | undefined
      );
      const hasBearerToken =
        typeof authHeader === 'string' && authHeader.toLowerCase().startsWith(BEARER_PREFIX);
      const hasAllowedBearerToken = hasBearerToken && allowBearerToken;

      if (requireApiKey) {
        if (!apiKey) {
          if (hasAllowedBearerToken) {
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
      } else {
        if (!allowNoApiKey && !apiKey && !hasAllowedBearerToken) {
          console.warn(
            `🚫 [RemoteAccessSec] [${requestId}] Missing OAuth token for agent: ${agentId}`
          );
          return res.status(401).json({
            error: 'Unauthorized',
            message: 'OAuth access token required. Complete the MCP OAuth flow for this agent.',
            code: 'MCP_OAUTH_TOKEN_REQUIRED',
          });
        }

        if (apiKey) {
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
      }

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

      // Step 5: Attach agent info to request and proceed
      req.agentId = agentId;
      req.agent = agent;

      const duration = Date.now() - startTime;
      console.log(
        `✅ [RemoteAccessSec] [${requestId}] Security checks passed for ${agentId} (${mode}) in ${duration}ms`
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

/** Security middleware for MCP (OAuth protected) endpoints */
export const mcpOAuthSecurity = createRemoteAccessSecurityMiddleware('mcp-oauth');

/** Security middleware for remote/public chat entry points */
export const remoteChatSecurity = createRemoteAccessSecurityMiddleware('remote-chat');

/** Security middleware for authenticated user chat endpoints */
export const userChatSecurity = createRemoteAccessSecurityMiddleware('user-chat');

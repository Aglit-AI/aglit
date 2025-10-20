import { NextFunction, Response } from 'express';
import { container } from 'tsyringe';
import { AgentManagementService } from '../services/agent/agent-management-service.js';
import { ApiKeyService } from '../services/auth/api-key-service.js';
import {
  PUBLIC_CHAT_SESSION_COOKIE,
  PUBLIC_CHAT_SESSION_TTL_MS,
  RemoteAccessService,
} from '../services/remote/remote-access-service.js';
import { getResolvedAgentId, SubdomainRequest } from './subdomain-resolver-middleware.js';

/**
 * Security options for remote access endpoints
 */
export interface RemoteAccessSecurityOptions {
  /** Which remote access type is required ('mcp', 'chat', or 'either') */
  requiredType: 'mcp' | 'chat' | 'either';
  /** Whether API key authentication is required */
  requireApiKey?: boolean;
  /** Whether to allow access if no API key is provided (for chat login page) */
  allowNoApiKey?: boolean;
  /** Whether bearer tokens may be accepted instead of an API key */
  allowBearerToken?: boolean;
}

/**
 * Extended request with agent information
 */
export interface RemoteAccessRequest extends SubdomainRequest {
  agentId?: string;
  agent?: any;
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

/**
 * Get agent config with caching
 */
async function getCachedAgentConfig(agentId: string): Promise<any> {
  const cached = agentConfigCache.get(agentId);
  const now = Date.now();

  // Return cached if still valid
  if (cached && (now - cached.timestamp) < CACHE_TTL_MS) {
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

    try {
      // Step 1: Resolve agent from subdomain
      let agentId: string;
      try {
        agentId = await getResolvedAgentId(req);
      } catch (resolveError) {
        console.error(`❌ [RemoteAccessSec] [${requestId}] Failed to resolve agent from subdomain:`, resolveError);
        return res.status(400).json({
          error: 'Bad Request',
          message: 'Could not determine agent from subdomain',
          code: 'SUBDOMAIN_RESOLUTION_FAILED'
        });
      }

      // Step 2: Get agent config (with caching)
      const agent = await getCachedAgentConfig(agentId);

      if (!agent) {
        console.warn(`⚠️ [RemoteAccessSec] [${requestId}] Agent not found: ${agentId}`);
        return res.status(404).json({
          error: 'Not Found',
          message: 'Agent not found',
          code: 'AGENT_NOT_FOUND'
        });
      }

      // Step 3: Runtime flag validation (CRITICAL SECURITY CHECK)
      let isAuthorized = false;

      if (options.requiredType === 'mcp') {
        isAuthorized = agent.remoteMcpEnabled === true;
        if (!isAuthorized) {
          console.warn(`🚫 [RemoteAccessSec] [${requestId}] Remote MCP not enabled for agent: ${agentId}`);
          return res.status(403).json({
            error: 'Forbidden',
            message: 'Remote MCP access is not enabled for this agent',
            code: 'REMOTE_MCP_DISABLED'
          });
        }
      } else if (options.requiredType === 'chat') {
        isAuthorized = agent.remotePublicChatEnabled === true;
        if (!isAuthorized) {
          console.warn(`🚫 [RemoteAccessSec] [${requestId}] Remote chat not enabled for agent: ${agentId}`);
          return res.status(403).json({
            error: 'Forbidden',
            message: 'Remote chat access is not enabled for this agent',
            code: 'REMOTE_CHAT_DISABLED'
          });
        }
      } else if (options.requiredType === 'either') {
        isAuthorized = agent.remoteMcpEnabled === true || agent.remotePublicChatEnabled === true;
        if (!isAuthorized) {
          console.warn(`🚫 [RemoteAccessSec] [${requestId}] Remote access not enabled for agent: ${agentId}`);
          return res.status(403).json({
            error: 'Forbidden',
            message: 'Remote access is not enabled for this agent',
            code: 'REMOTE_ACCESS_DISABLED'
          });
        }
      }

      // Step 4: API key authentication (if required)
      const authHeader =
        typeof req.headers.authorization === 'string' ? req.headers.authorization : undefined;
      const hasBearerToken = Boolean(authHeader && authHeader.startsWith('Bearer '));

      if (options.requireApiKey) {
        const apiKey = req.headers['x-api-key'] as string | undefined;

        if (!apiKey) {
          if (hasBearerToken && options.allowBearerToken) {
            console.log(
              `🔑 [RemoteAccessSec] [${requestId}] Bearer token accepted for agent: ${agentId}`
            );
          } else if (options.allowNoApiKey) {
            console.log(
              `🔓 [RemoteAccessSec] [${requestId}] Proceeding without API key (allowNoApiKey=true)`
            );
          } else {
            console.warn(`🚫 [RemoteAccessSec] [${requestId}] Missing API key for agent: ${agentId}`);
            return res.status(401).json({
              error: 'Unauthorized',
              message: 'API key is required. Please provide an x-api-key header.',
              code: 'API_KEY_REQUIRED',
            });
          }
        } else {
          if (hasBearerToken && !options.allowBearerToken) {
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
            console.warn(`🚫 [RemoteAccessSec] [${requestId}] Invalid API key for agent: ${agentId}`);
            return res.status(401).json({
              error: 'Unauthorized',
              message: 'Invalid API key',
              code: 'INVALID_API_KEY',
            });
          }

          console.log(`✅ [RemoteAccessSec] [${requestId}] API key validated for agent: ${agentId}`);
        }
      } else if (hasBearerToken && !options.allowBearerToken) {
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
      console.log(`✅ [RemoteAccessSec] [${requestId}] Security checks passed for ${agentId} (${options.requiredType}) in ${duration}ms`);

      next();
    } catch (error) {
      const duration = Date.now() - startTime;
      console.error(`❌ [RemoteAccessSec] [${requestId}] Security middleware error after ${duration}ms:`, error);
      return res.status(500).json({
        error: 'Internal Server Error',
        message: 'Security validation failed',
        code: 'SECURITY_VALIDATION_ERROR'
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
  requireApiKey: true
});

/** Security middleware for Chat endpoints (API key optional - validated in handler) */
export const chatSecurity = createRemoteAccessSecurityMiddleware({
  requiredType: 'chat',
  requireApiKey: false,
  allowNoApiKey: true,
  allowBearerToken: true
});

/** Security middleware for Chat API endpoints (requires API key) */
export const chatApiSecurity = createRemoteAccessSecurityMiddleware({
  requiredType: 'chat',
  requireApiKey: true
});

/** Security middleware that accepts either MCP or Chat access */
export const eitherAccessSecurity = createRemoteAccessSecurityMiddleware({
  requiredType: 'either',
  requireApiKey: true
});

import { deriveSubdomainHash } from '@aglit-ai/crypto';
import { NextFunction, Request, Response } from 'express';
import { container } from 'tsyringe';
import { RemoteAccessService } from '../services/remote/remote-access-service';
import { getRemoteInfraConfig } from '../config/remote-config';
import { getAgentIdFromLocalPort } from '../services/remote/tunnel-providers/local-tunnel-provider';

// NOTE: We read config at runtime, not module load time, because dotenv may not have
// loaded yet when this module is first imported. Using getters ensures we always get
// the latest config values.
function getDomainRoot(): string {
  return getRemoteInfraConfig().domainRoot;
}

function getDomainSuffix(): string {
  return `.${getDomainRoot()}`;
}

function getTunnelProvider(): string {
  return getRemoteInfraConfig().tunnelProviderId;
}

function getTunnelsEnabled(): boolean {
  return getRemoteInfraConfig().features.tunnelsEnabled;
}

function isManagedTunnelHost(hostname: string): boolean {
  if (!getTunnelsEnabled()) {
    return false;
  }

  switch (getTunnelProvider()) {
    case 'trycloudflare':
      return hostname.endsWith('.trycloudflare.com');
    default:
      return false;
  }
}

/**
 * Subdomain Resolution Middleware
 * Extracts subdomain hash from Host header and resolves to agent ID for multi-tenant routing
 */

export interface SubdomainRequest extends Request {
  resolvedAgent?: {
    agentId: string;
    subdomainHash: string;
    publicKey?: string;
    isVerified: boolean;
  };
}

export interface SubdomainResolutionOptions {
  allowLocalhost?: boolean;
  requireVerification?: boolean;
  fallbackAgentId?: string;
}

const ROOT_AGENT_ID = 'root-agent';

function isWorkspaceScopedRequest(req: Request): boolean {
  const originalUrl = typeof req.originalUrl === 'string' ? req.originalUrl : req.url || '';
  if (
    originalUrl.startsWith('/remote-access/workspaces') ||
    originalUrl === '/workspaces' ||
    originalUrl.startsWith('/workspaces/')
  ) {
    return true;
  }

  const workspaceId =
    typeof req.query?.workspaceId === 'string'
      ? req.query.workspaceId.trim()
      : Array.isArray(req.query?.workspaceId)
        ? String(req.query.workspaceId[0] ?? '').trim()
        : '';
  return workspaceId.length > 0;
}

function getEffectiveExternalHost(req: Request): string | undefined {
  return (
    req.get('X-Aglit-Original-Host') ||
    req.get('X-Original-Host') ||
    req.get('X-Forwarded-Host') ||
    req.get('Host') ||
    undefined
  );
}

/**
 * Extract subdomain from Host header
 * Supports formats:
 * - e36105fdee37ac5be8fb3515668beb104dae851f.aglit.ai (hash subdomain)
 * - e36105fdee37ac5be8fb3515668beb104dae851f.localhost:8081 (development)
 * - adam-scientists-headquarters-weblog.trycloudflare.com (tunnel URL)
 * - custom.domain.com (for verified custom domains)
 */
function extractSubdomain(host: string, options: SubdomainResolutionOptions = {}): string | null {
  if (!host) return null;

  // Remove port if present
  const hostWithoutPort = host.split(':')[0];
  const lowerHost = hostWithoutPort.toLowerCase();

  // Handle localhost development
  if (options.allowLocalhost && lowerHost.endsWith('.localhost')) {
    const parts = hostWithoutPort.split('.');
    return parts.length >= 2 ? parts[0] : null;
  }

  // Handle production domains (*.domainRoot)
  if (lowerHost.endsWith(getDomainSuffix().toLowerCase())) {
    const parts = hostWithoutPort.split('.');
    return parts.length >= 3 ? parts[0] : null;
  }

  // Handle managed tunnel URLs (e.g., *.trycloudflare.com)
  if (isManagedTunnelHost(lowerHost)) {
    return hostWithoutPort; // Return full hostname for tunnel URL resolution
  }

  // Handle custom verified domains
  // For custom domains, the entire hostname becomes the "subdomain" identifier
  if (hostWithoutPort.includes('.') && !hostWithoutPort.startsWith('localhost')) {
    return hostWithoutPort;
  }

  return null;
}

/**
 * Resolve agent from subdomain hash or tunnel URL using existing crypto utilities
 */
async function resolveAgentFromSubdomain(
  subdomain: string,
  options: SubdomainResolutionOptions = {}
): Promise<{
  agentId: string;
  subdomainHash: string;
  publicKey?: string;
  isVerified: boolean;
} | null> {
  try {
    let remoteAccessService: RemoteAccessService;
    try {
      // Try to get the registered instance first, fallback to resolve if needed
      if (container.isRegistered('RemoteAccessService')) {
        remoteAccessService = container.resolve('RemoteAccessService') as RemoteAccessService;
      } else {
        remoteAccessService = container.resolve<RemoteAccessService>('RemoteAccessService');
      }
    } catch (error) {
      console.error(`❌ [Subdomain] Failed to resolve RemoteAccessService:`, error);
      return null;
    }

    // Only support managed tunnel URLs (e.g., TryCloudflare)
    if (subdomain.includes('.') && isManagedTunnelHost(subdomain.toLowerCase())) {
      // Use the new cloudflareURLToAgent method for direct tunnel URL lookup
      const agent = await remoteAccessService.cloudflareURLToAgent(subdomain);

      if (agent) {
        // Validate that the agent actually exists (hasn't been deleted)
        try {
          const agentManagementService = container.resolve('AgentManagementService') as any;
          const existingAgent = await agentManagementService.getAgent(agent.id);
          if (!existingAgent) {
            return null; // Return null to indicate the agent no longer exists
          }
        } catch (agentError) {
          return null;
        }

        // Check if the agent is actually published for external access
        const isRemoteAccessEnabled = await remoteAccessService.isRemoteAccessEnabled(agent.id);
        if (!isRemoteAccessEnabled) {
          return null; // Return null to indicate no valid resolution
        }

        await remoteAccessService.updateLastUsed(agent.id);

        return {
          agentId: agent.id,
          subdomainHash: subdomain,
          publicKey: agent.publicKey,
          isVerified: true,
        };
      }
    }

    // Handle stable subdomain hashes (*.domainRoot)
    if (!subdomain.includes('.')) {
      const agent = await remoteAccessService.subdomainHashToAgent(subdomain);

      if (agent) {
        try {
          const agentManagementService = container.resolve('AgentManagementService') as any;
          const existingAgent = await agentManagementService.getAgent(agent.id);
          if (!existingAgent) {
            return null;
          }
        } catch (agentError) {
          return null;
        }

        const isRemoteAccessEnabled = await remoteAccessService.isRemoteAccessEnabled(agent.id);
        if (!isRemoteAccessEnabled) {
          return null;
        }

        await remoteAccessService.updateLastUsed(agent.id);

        return {
          agentId: agent.id,
          subdomainHash: subdomain,
          publicKey: agent.publicKey,
          isVerified: true, // Stable domains require registration, treat as verified
        };
      }
    }

    // Case 3: Development fallback
    if (options.fallbackAgentId && options.allowLocalhost) {
      return {
        agentId: options.fallbackAgentId,
        subdomainHash: subdomain,
        isVerified: false,
      };
    }

    return null;
  } catch (error) {
    console.error(`❌ [Subdomain] Error resolving agent from subdomain ${subdomain}:`, error);
    return null;
  }
}

/**
 * Add privacy headers for subdomain routes - only allow tracking on aglit.ai
 */
function addPrivacyHeaders(_req: Request, res: Response, host: string) {
  const hostWithoutPort = host.split(':')[0];
  const lowerHost = hostWithoutPort.toLowerCase();

  // Only allow tracking on the primary domain, block all others
  if (
    !lowerHost.endsWith(getDomainSuffix().toLowerCase()) &&
    lowerHost !== getDomainRoot().toLowerCase()
  ) {
    res.setHeader('DNT', '1'); // Do Not Track
    res.setHeader('X-Do-Not-Track', '1');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow, nosnippet, noarchive, noimageindex');
  }
}

/**
 * Subdomain resolution middleware factory
 */
export function createSubdomainResolver(options: SubdomainResolutionOptions = {}) {
  return async (req: SubdomainRequest, res: Response, next: NextFunction) => {
    try {
      // Ignore bare HEAD / probes (Cloudflare/health checks) without forcing subdomain resolution
      const path = typeof req.path === 'string' ? req.path : req.url || '';
      if (req.method === 'HEAD' && (path === '/' || path === '')) {
        return next();
      }

      // Check X-Forwarded-Host first (set by Cloudflare Worker proxy)
      // Then fall back to Host header for direct tunnel access
      const host = getEffectiveExternalHost(req);

      if (!host) {
        console.log('⚠️ [Subdomain] No Host or X-Forwarded-Host header found in request');
        return next();
      }

      // Add privacy headers for all subdomain requests
      addPrivacyHeaders(req, res, host);

      // SECURITY: x-aglit-agent-id header is NOT supported for agent resolution.
      // All remote access requests MUST resolve the agent from the subdomain/domain.
      // This prevents agent ID injection attacks.

      // Local tunnel port-based routing (dev only)
      // The proxy sets x-local-tunnel-port header, and we look up the agentId
      // from our internal registry - this cannot be spoofed because the registry
      // is only populated by our own tunnel provider
      const tunnelProvider = getTunnelProvider();
      if (tunnelProvider === 'local') {
        const localPortHeader = req.headers['x-local-tunnel-port'];
        const forwardedHostHeader = req.headers['x-forwarded-host'];
        const originalHostHeader = req.headers['x-original-host'];

        const parsePortFromHost = (hostValue: unknown): number | null => {
          const raw =
            typeof hostValue === 'string'
              ? hostValue
              : Array.isArray(hostValue)
                ? hostValue[0]
                : null;
          if (!raw) {
            return null;
          }
          const trimmed = raw.trim();
          if (!trimmed.includes(':')) {
            return null;
          }
          const parts = trimmed.split(':');
          const portPart = parts[parts.length - 1];
          const parsed = parseInt(portPart, 10);
          return Number.isNaN(parsed) ? null : parsed;
        };

        const localPort =
          typeof localPortHeader === 'string'
            ? parseInt(localPortHeader, 10)
            : Array.isArray(localPortHeader)
              ? parseInt(localPortHeader[0], 10)
              : null;

        const forwardedPort =
          localPort ??
          parsePortFromHost(forwardedHostHeader) ??
          parsePortFromHost(originalHostHeader);

        const resolvedPort = forwardedPort ?? localPort;
        if (resolvedPort && !isNaN(resolvedPort)) {
          const agentId = getAgentIdFromLocalPort(resolvedPort);

          if (agentId) {
            req.resolvedAgent = {
              agentId,
              subdomainHash: `local-port-${resolvedPort}`,
              isVerified: true, // Internal registry lookup, trusted
            };
            return next();
          }
        }
      }

      const subdomain = extractSubdomain(host, options);

      if (!subdomain) {
        // Only log when it's not localhost (since localhost is expected to have no subdomain)
        if (!host.includes('localhost')) {
          console.log(`⚠️ [Subdomain] No subdomain extracted from host: ${host}`);
        }
        return next();
      }

      const resolvedAgent = await resolveAgentFromSubdomain(subdomain, options);

      if (resolvedAgent) {
        req.resolvedAgent = resolvedAgent;
      } else if (isWorkspaceScopedRequest(req)) {
        req.resolvedAgent = {
          agentId: ROOT_AGENT_ID,
          subdomainHash: subdomain,
          isVerified: true,
        };
      }

      next();
    } catch (error) {
      console.error('❌ [Subdomain] Middleware error:', error);
      next(); // Continue without resolution rather than failing the request
    }
  };
}

/**
 * Get resolved agent ID from request - throws error if not resolved
 *
 * SECURITY: This function ONLY resolves agents from subdomains/domains.
 * Query parameters are NOT accepted here. User chat routes that need
 * query param support must handle it explicitly in their own handlers.
 */
export async function getResolvedAgentId(req: SubdomainRequest): Promise<string> {
  // Check if agent was already resolved from subdomain
  if (req.resolvedAgent?.agentId) {
    return req.resolvedAgent.agentId;
  }

  // SECURITY: No query param fallback - only subdomain resolution is allowed
  // User chat routes handle query params explicitly in their own handlers

  // If not resolved, try to resolve it now by looking up the effective external host first.
  // The public proxy preserves the workspace/company vanity hostname in X-Forwarded-Host even
  // when the actual transport Host is a tunnel URL.
  const host = getEffectiveExternalHost(req);

  if (!host) {
    throw new Error('No Host header found in request');
  }

  try {
    // Extract hostname and port from host
    const [hostWithoutPort, portStr] = host.split(':');
    const port = portStr ? parseInt(portStr, 10) : null;

    // Handle local tunnel URLs in development only (localhost:PORT or 127.0.0.1:PORT)
    // The port identifies the agent via the local tunnel registry
    const isLocalDev = process.env.NODE_ENV !== 'production' && getTunnelProvider() === 'local';
    if (
      isLocalDev &&
      (hostWithoutPort === 'localhost' || hostWithoutPort === '127.0.0.1') &&
      port
    ) {
      const agentId = getAgentIdFromLocalPort(port);
      if (agentId) {
        console.log(
          `✅ [getResolvedAgentId] Resolved agent ${agentId} from local tunnel port ${port}`
        );
        return agentId;
      }
      // Fall through to other resolution methods if local tunnel lookup fails
      console.warn(
        `⚠️ [getResolvedAgentId] No agent found in local tunnel registry for port ${port}`
      );
    }

    // Handle Cloudflare tunnel URLs (*.trycloudflare.com)
    if (hostWithoutPort.endsWith('.trycloudflare.com')) {
      const remoteAccessService = container.resolve<RemoteAccessService>('RemoteAccessService');
      const agent = await remoteAccessService.cloudflareURLToAgent(hostWithoutPort);

      if (!agent) {
        if (isWorkspaceScopedRequest(req)) {
          return ROOT_AGENT_ID;
        }
        throw new Error(
          'No agent resolved from Cloudflare URL. Subdomain resolution is required for external requests.'
        );
      }

      return agent.id;
    }

    // Handle stable subdomains (*.aglit.ai)
    if (hostWithoutPort.endsWith('.aglit.ai')) {
      const subdomain = hostWithoutPort.split('.aglit.ai')[0];
      if (!subdomain) {
        throw new Error('Invalid aglit.ai domain format.');
      }

      const remoteAccessService = container.resolve<RemoteAccessService>('RemoteAccessService');
      const agent = await remoteAccessService.subdomainHashToAgent(subdomain);

      if (!agent) {
        if (isWorkspaceScopedRequest(req)) {
          return ROOT_AGENT_ID;
        }
        throw new Error(
          'No agent resolved from aglit.ai domain. Subdomain resolution is required for external requests.'
        );
      }

      return agent.id;
    }

    // Look up agent in RemoteAccessService using Cloudflare URL method
    const remoteAccessService = container.resolve<RemoteAccessService>('RemoteAccessService');
    const agent = await remoteAccessService.cloudflareURLToAgent(hostWithoutPort);

    if (!agent) {
      throw new Error(
        'No agent resolved from subdomain. Subdomain resolution is required for external requests.'
      );
    }

    return agent.id;
  } catch (error) {
    console.error(`❌ [getResolvedAgentId] Error during domain lookup:`, error);
    throw new Error(
      'No agent resolved from subdomain. Subdomain resolution is required for external requests.'
    );
  }
}

/**
 * Check if request has verified agent resolution
 */
export function hasVerifiedAgent(req: SubdomainRequest): boolean {
  return Boolean(req.resolvedAgent?.isVerified);
}

/**
 * Route restriction middleware for published chat pages
 * Only allows access to chat-related endpoints, blocks all other routes
 */
export function createPublicChatRouteRestriction() {
  const allowedRoutes = [
    '/chats',
    '/health',
    '/chat/assets/',
    '/anthropic.png',
    '/chat-gpt.png',
    '/claude.png',
    '/gemini.png',
    '/google.png',
    '/grok.png',
    '/logo.png',
    '/xai.png',
    '/favicon.png',
    '/vite.svg',
  ];

  const allowedPrefixes = ['/chats/assets/', '/assets/', '/screenshots/'];

  // MCP-related paths that should be allowed for MCP published agents
  const mcpPaths = [
    '/',
    '/.well-known/oauth-protected-resource',
    '/.well-known/oauth-authorization-server',
  ];

  return async (req: SubdomainRequest, res: Response, next: NextFunction) => {
    // Only apply restrictions if this is a resolved subdomain (published agent)
    if (!req.resolvedAgent?.agentId) {
      return next();
    }

    const path = req.path;

    // Check if this is an MCP-related path - always allow for MCP published agents
    if (mcpPaths.includes(path)) {
      return next();
    }

    // Check if agent is published as chat - only restrict if remotePublicChatEnabled
    try {
      const agentManagementService = container.resolve('AgentManagementService') as any;
      const agent = await agentManagementService.getAgent(req.resolvedAgent.agentId);

      // Only apply restrictions if this is a CHAT-published agent
      if (!agent?.remotePublicChatEnabled) {
        return next(); // Not chat-published, allow all routes (likely MCP)
      }
    } catch (error) {
      console.error('❌ [RouteRestriction] Error checking agent type:', error);
      return next(); // On error, don't block
    }

    // Check if path is in allowed routes
    if (allowedRoutes.includes(path)) {
      return next();
    }

    // Check if path starts with allowed prefix
    if (allowedPrefixes.some(prefix => path.startsWith(prefix))) {
      return next();
    }

    // Block all other routes for chat-published agents
    console.log(`🚫 [RouteRestriction] Blocked access to ${path} from published chat subdomain`);
    res.status(404).json({
      error: 'Not Found',
      message: 'This endpoint is not available on published chat pages',
    });
  };
}

/**
 * Generate subdomain hash for an agent's public key
 */
export function generateSubdomainForAgent(publicKey: string): string {
  return deriveSubdomainHash(publicKey, 'remote-access-agent');
}

/**
 * Create full subdomain URL for an agent
 */
export function createAgentSubdomainUrl(
  publicKey: string,
  baseHost: string = 'aglit.ai',
  protocol: string = 'https'
): string {
  const subdomainHash = generateSubdomainForAgent(publicKey);
  return `${protocol}://${subdomainHash}.${baseHost}`;
}

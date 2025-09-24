import { CryptoUtils } from '@aglit-ai/crypto';
import { NextFunction, Request, Response } from 'express';
import { container } from 'tsyringe';
import { RemoteAccessService } from '../services/remote/remote-access-service';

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

  // Handle localhost development
  if (options.allowLocalhost && hostWithoutPort.endsWith('.localhost')) {
    const parts = hostWithoutPort.split('.');
    const subdomain = parts.length >= 3 ? parts[0] : null;
    console.log(`🔍 [Subdomain] Localhost subdomain: ${subdomain}`);
    return subdomain;
  }

  // Handle production domains (*.aglit.ai)
  if (hostWithoutPort.endsWith('.aglit.ai')) {
    const parts = hostWithoutPort.split('.');
    const subdomain = parts.length >= 3 ? parts[0] : null;
    console.log(`🔍 [Subdomain] Production aglit.ai subdomain: ${subdomain}`);
    return subdomain;
  }

  // Handle TryCloudflare tunnel URLs (*.trycloudflare.com)
  if (hostWithoutPort.endsWith('.trycloudflare.com')) {
    console.log(`🔍 [Subdomain] TryCloudflare tunnel detected: ${hostWithoutPort}`);
    return hostWithoutPort; // Return full hostname for tunnel URL resolution
  }

  // Handle custom verified domains
  // For custom domains, the entire hostname becomes the "subdomain" identifier
  if (hostWithoutPort.includes('.') && !hostWithoutPort.startsWith('localhost')) {
    console.log(`🔍 [Subdomain] Custom domain detected: ${hostWithoutPort}`);
    return hostWithoutPort;
  }

  // Only log when it's not localhost (since localhost is expected to have no subdomain)
  if (!hostWithoutPort.includes('localhost')) {
    console.log(`🔍 [Subdomain] No subdomain pattern matched for: ${hostWithoutPort}`);
  }
  return null;
}

/**
 * Resolve agent from subdomain hash or tunnel URL using existing crypto utilities
 */
async function resolveAgentFromSubdomain(
  subdomain: string,
  options: SubdomainResolutionOptions = {}
): Promise<{ agentId: string; subdomainHash: string; publicKey?: string; isVerified: boolean } | null> {
  try {
    console.log(`🔍 [Subdomain] Attempting to resolve subdomain: ${subdomain}`);

    let remoteAccessService: RemoteAccessService;
    try {
      // Try to get the registered instance first, fallback to resolve if needed
      if (container.isRegistered('RemoteAccessService')) {
        remoteAccessService = container.resolve('RemoteAccessService') as RemoteAccessService;
        console.log(`✅ [Subdomain] RemoteAccessService resolved from registered instance`);
      } else {
        remoteAccessService = container.resolve<RemoteAccessService>('RemoteAccessService');
        console.log(`✅ [Subdomain] RemoteAccessService resolved from class`);
      }
    } catch (error) {
      console.error(`❌ [Subdomain] Failed to resolve RemoteAccessService:`, error);
      return null;
    }

    // Only support temporary Cloudflare URLs (*.trycloudflare.com)
    if (subdomain.includes('.')) {
      // console.log(`🔍 [Subdomain] Attempting Cloudflare URL resolution for: ${subdomain}`);

      // Use the new cloudflareURLToAgent method for direct tunnel URL lookup
      const agent = await remoteAccessService.cloudflareURLToAgent(subdomain);
      // console.log(`🔍 [Subdomain] Cloudflare URL service returned: ${agent ? agent.id : 'null'}`);

      if (agent) {
        // console.log(`✅ [Subdomain] Found Cloudflare URL mapping: ${subdomain} -> ${agent.id}`);

        // Validate that the agent actually exists (hasn't been deleted)
        try {
          const agentManagementService = container.resolve('AgentManagementService') as any;
          const existingAgent = await agentManagementService.getAgent(agent.id);
          if (!existingAgent) {
            console.log(`❌ [Subdomain] Agent ${agent.id} found in remote access mapping but agent was deleted`);
            return null; // Return null to indicate the agent no longer exists
          }
        } catch (agentError) {
          console.log(`❌ [Subdomain] Agent ${agent.id} not found in agent management service (deleted):`, agentError);
          return null;
        }

        // Check if the agent is actually published for external access
        const isRemoteAccessEnabled = remoteAccessService.isRemoteAccessEnabled(agent.id);
        if (!isRemoteAccessEnabled) {
          console.log(`❌ [Subdomain] Agent ${agent.id} found in mappings but not published for external access`);
          return null; // Return null to indicate no valid resolution
        }

        // console.log(`✅ [Subdomain] Agent ${agent.id} is published and accessible via Cloudflare URL`);
        await remoteAccessService.updateLastUsed(agent.id);

        return {
          agentId: agent.id,
          subdomainHash: subdomain, // Use Cloudflare URL as identifier
          publicKey: agent.publicKey,
          isVerified: true // Cloudflare URL resolution is verified through mapping service
        };
      } else {
        console.log(`⚠️ [Subdomain] No Cloudflare URL mapping found for: ${subdomain}`);
      }
    }

    // Case 3: Development fallback
    if (options.fallbackAgentId && options.allowLocalhost) {
      console.log(`🔍 [Subdomain] Using fallback agent: ${options.fallbackAgentId} for subdomain: ${subdomain}`);
      return {
        agentId: options.fallbackAgentId,
        subdomainHash: subdomain,
        isVerified: false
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
function addPrivacyHeaders(req: Request, res: Response, host: string) {
  const hostWithoutPort = host.split(':')[0];

  // Only allow tracking on aglit.ai domain, block all others
  if (!hostWithoutPort.endsWith('.aglit.ai') && hostWithoutPort !== 'aglit.ai') {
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
      const host = req.get('Host');

      if (!host) {
        console.log('⚠️ [Subdomain] No Host header found in request');
        return next();
      }

      // Add privacy headers for all subdomain requests
      addPrivacyHeaders(req, res, host);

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
        console.log(`✅ [Subdomain] Resolved ${subdomain} -> agent: ${resolvedAgent.agentId}`);
      } else {
        console.log(`⚠️ [Subdomain] Could not resolve agent for subdomain: ${subdomain}`);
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
 */
export async function getResolvedAgentId(req: SubdomainRequest): Promise<string> {
  // First try to use already resolved agent
  if (req.resolvedAgent?.agentId) {
    console.log(`✅ [getResolvedAgentId] Using pre-resolved agent: ${req.resolvedAgent.agentId}`);
    return req.resolvedAgent.agentId;
  }

  // If not resolved, try to resolve it now by looking up the domain/subdomain
  const host = req.get('Host');
  console.log(`🔍 [getResolvedAgentId] No pre-resolved agent, attempting lookup for host: ${host}`);

  if (!host) {
    throw new Error('No Host header found in request');
  }

  try {
    // Extract hostname from host (only support full domain Cloudflare URLs)
    const hostWithoutPort = host.split(':')[0];

    // Only handle Cloudflare tunnel URLs (*.trycloudflare.com)
    if (!hostWithoutPort.endsWith('.trycloudflare.com')) {
      console.log(`❌ [getResolvedAgentId] Host is not a Cloudflare URL: ${host}`);
      throw new Error('Only Cloudflare tunnel URLs are supported. Subdomain resolution is required for external requests.');
    }

    console.log(`🔍 [getResolvedAgentId] Looking up Cloudflare URL: ${hostWithoutPort}`);

    // Look up agent in RemoteAccessService using Cloudflare URL method
    const remoteAccessService = container.resolve<RemoteAccessService>('RemoteAccessService');
    const agent = await remoteAccessService.cloudflareURLToAgent(hostWithoutPort);

    if (!agent) {
      console.log(`❌ [getResolvedAgentId] No agent mapping found for Cloudflare URL: ${hostWithoutPort}`);
      throw new Error('No agent resolved from Cloudflare URL. Subdomain resolution is required for external requests.');
    }

    console.log(`✅ [getResolvedAgentId] Found agent mapping: ${hostWithoutPort} -> ${agent.id}`);
    return agent.id;

  } catch (error) {
    console.error(`❌ [getResolvedAgentId] Error during domain lookup:`, error);
    throw new Error('No agent resolved from subdomain. Subdomain resolution is required for external requests.');
  }
}

/**
 * Check if request has verified agent resolution
 */
export function hasVerifiedAgent(req: SubdomainRequest): boolean {
  return Boolean(req.resolvedAgent?.isVerified);
}

/**
 * Generate subdomain hash for an agent's public key
 */
export function generateSubdomainForAgent(publicKey: string): string {
  // Note: This function is deprecated in the new architecture
  // For backwards compatibility, use a default agentId
  return CryptoUtils.deriveSubdomainHash(publicKey, 'legacy-subdomain');
}

/**
 * Create full subdomain URL for an agent
 */
export function createAgentSubdomainUrl(publicKey: string, baseHost: string = 'aglit.ai', protocol: string = 'https'): string {
  const subdomainHash = generateSubdomainForAgent(publicKey);
  return `${protocol}://${subdomainHash}.${baseHost}`;
}

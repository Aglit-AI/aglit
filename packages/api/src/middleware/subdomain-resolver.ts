import { Request, Response, NextFunction } from 'express';
import { container } from 'tsyringe';
import { CryptoUtils } from '@aglit-ai/crypto';
import { AgentManagementService } from '../services/agent-management-service';
import { DomainVerificationService } from '../services/domain-verification-service';
import { SubdomainMappingService } from '../services/subdomain-mapping-service';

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
 * - e36105fdee37ac5be8fb3515668beb104dae851f.aglit.ai
 * - e36105fdee37ac5be8fb3515668beb104dae851f.localhost:8081 (development)
 * - custom.domain.com (for verified custom domains)
 */
function extractSubdomain(host: string, options: SubdomainResolutionOptions = {}): string | null {
  if (!host) return null;

  // Remove port if present
  const hostWithoutPort = host.split(':')[0];

  // Handle localhost development
  if (options.allowLocalhost && hostWithoutPort.endsWith('.localhost')) {
    const parts = hostWithoutPort.split('.');
    return parts.length >= 3 ? parts[0] : null;
  }

  // Handle production domains (*.aglit.ai)
  if (hostWithoutPort.endsWith('.aglit.ai')) {
    const parts = hostWithoutPort.split('.');
    return parts.length >= 3 ? parts[0] : null;
  }

  // Handle custom verified domains
  // For custom domains, the entire hostname becomes the "subdomain" identifier
  if (hostWithoutPort.includes('.') && !hostWithoutPort.startsWith('localhost')) {
    return hostWithoutPort;
  }

  return null;
}

/**
 * Resolve agent from subdomain hash using existing crypto utilities
 */
async function resolveAgentFromSubdomain(
  subdomain: string,
  options: SubdomainResolutionOptions = {}
): Promise<{ agentId: string; subdomainHash: string; publicKey?: string; isVerified: boolean } | null> {
  try {
    const subdomainMappingService = container.resolve(SubdomainMappingService);
    const domainVerificationService = container.resolve(DomainVerificationService);

    // Case 1: Subdomain is a 40-character hex hash (RSA key-derived)
    if (/^[a-f0-9]{40}$/i.test(subdomain)) {
      const subdomainHash = subdomain.toLowerCase();

      // Use the persistent subdomain mapping service
      const agent = await subdomainMappingService.findAgentBySubdomainHash(subdomainHash);

      if (agent) {
        return {
          agentId: agent.id,
          subdomainHash,
          publicKey: agent.publicKey,
          isVerified: true // Hash-based resolution is inherently verified
        };
      }
    }

    // Case 2: Custom domain resolution (future enhancement)
    if (subdomain.includes('.')) {
      // TODO: Implement custom domain mapping when DomainVerificationService supports it
      // const domainMapping = await domainVerificationService.getCustomDomainMapping?.(subdomain);
      // if (domainMapping) {
      //   return {
      //     agentId: domainMapping.agentId,
      //     subdomainHash: domainMapping.subdomainHash,
      //     publicKey: domainMapping.publicKey,
      //     isVerified: domainMapping.isVerified
      //   };
      // }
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

      const subdomain = extractSubdomain(host, options);

      if (!subdomain) {
        console.log(`⚠️ [Subdomain] No subdomain extracted from host: ${host}`);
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
 * Get resolved agent from request or throw error
 */
export function requireResolvedAgent(req: SubdomainRequest): NonNullable<SubdomainRequest['resolvedAgent']> {
  if (!req.resolvedAgent) {
    throw new Error('No agent resolved from subdomain. Ensure subdomain resolver middleware is properly configured.');
  }
  return req.resolvedAgent;
}

/**
 * Get resolved agent ID from request with fallback
 */
export function getResolvedAgentId(req: SubdomainRequest, fallback?: string): string {
  return req.resolvedAgent?.agentId || fallback || 'executive-assistant-default';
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
  return CryptoUtils.deriveSubdomainHash(publicKey);
}

/**
 * Create full subdomain URL for an agent
 */
export function createAgentSubdomainUrl(publicKey: string, baseHost: string = 'aglit.ai', protocol: string = 'https'): string {
  const subdomainHash = generateSubdomainForAgent(publicKey);
  return `${protocol}://${subdomainHash}.${baseHost}`;
}
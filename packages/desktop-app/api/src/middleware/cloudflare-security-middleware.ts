import { Request, Response, NextFunction } from 'express';

interface CloudflareSecurityOptions {
  enforceCloudflareOrigin?: boolean;
  allowDirectAccess?: boolean;
  trustedSubdomains?: string[];
  debugMode?: boolean;
  validateSubdomainAccess?: boolean;
}

interface CloudflareHeaders {
  'cf-ray'?: string;
  'cf-connecting-ip'?: string;
  'cf-visitor'?: string;
  'cf-country'?: string;
  'cf-ipcountry'?: string;
  'x-forwarded-for'?: string;
  'x-forwarded-proto'?: string;
}

interface SecurityValidationResult {
  isValid: boolean;
  origin: 'cloudflare' | 'direct' | 'unknown';
  clientIP?: string;
  country?: string;
  subdomain?: string;
  errors: string[];
  warnings: string[];
}

export class CloudflareSecurityMiddleware {
  private options: Required<CloudflareSecurityOptions>;

  constructor(options: CloudflareSecurityOptions = {}) {
    this.options = {
      enforceCloudflareOrigin: true,
      allowDirectAccess: false,
      trustedSubdomains: [],
      debugMode: false,
      validateSubdomainAccess: true,
      ...options,
    };
  }

  /**
   * Main middleware function for Express
   */
  middleware() {
    return (req: Request, res: Response, next: NextFunction) => {
      const validation = this.validateRequest(req);

      if (this.options.debugMode) {
        console.log('🔒 [CloudflareSecurity] Request validation:', {
          url: req.url,
          origin: validation.origin,
          subdomain: validation.subdomain,
          isValid: validation.isValid,
          errors: validation.errors,
          warnings: validation.warnings,
        });
      }

      // Add security information to request for downstream use
      (req as any).security = validation;

      if (!validation.isValid) {
        return res.status(403).json({
          success: false,
          error: 'Access denied',
          details: this.options.debugMode ? validation.errors : undefined,
          timestamp: new Date().toISOString(),
        });
      }

      if (validation.warnings.length > 0 && this.options.debugMode) {
        console.warn('⚠️ [CloudflareSecurity] Warnings:', validation.warnings);
      }

      next();
    };
  }

  /**
   * Validate incoming request for Cloudflare origin and security
   */
  private validateRequest(req: Request): SecurityValidationResult {
    const headers = req.headers as CloudflareHeaders;
    const result: SecurityValidationResult = {
      isValid: false,
      origin: 'unknown',
      errors: [],
      warnings: [],
    };

    // Extract subdomain from request
    const subdomain = this.extractSubdomain(req);
    result.subdomain = subdomain;

    // Check for Cloudflare headers
    const hasCloudflareHeaders = this.hasCloudflareHeaders(headers);

    if (hasCloudflareHeaders) {
      result.origin = 'cloudflare';
      result.clientIP = headers['cf-connecting-ip'];
      result.country = headers['cf-country'] || headers['cf-ipcountry'];

      // Validate Cloudflare headers are consistent
      const cloudflareValidation = this.validateCloudflareHeaders(headers);
      if (!cloudflareValidation.isValid) {
        result.errors.push(...cloudflareValidation.errors);
        return result;
      }

      // Check if subdomain access is properly configured
      if (this.options.validateSubdomainAccess && subdomain) {
        const subdomainValidation = this.validateSubdomainAccess(subdomain, req);
        if (!subdomainValidation.isValid) {
          result.errors.push(...subdomainValidation.errors);
          return result;
        }
        result.warnings.push(...subdomainValidation.warnings);
      }

      result.isValid = true;
      return result;
    }

    // Direct access (not through Cloudflare)
    result.origin = 'direct';
    result.clientIP = this.getDirectClientIP(req);

    if (this.options.allowDirectAccess) {
      result.isValid = true;
      result.warnings.push('Direct access allowed (bypass Cloudflare security)');
      return result;
    }

    if (this.options.enforceCloudflareOrigin) {
      result.errors.push(
        'Direct access not allowed - requests must come through Cloudflare tunnel'
      );
      return result;
    }

    // Neither Cloudflare nor direct access is allowed
    result.errors.push('Invalid request origin');
    return result;
  }

  /**
   * Check if request has valid Cloudflare headers
   */
  private hasCloudflareHeaders(headers: CloudflareHeaders): boolean {
    // CF-Ray is the most reliable indicator of Cloudflare origin
    return !!(headers['cf-ray'] && headers['cf-connecting-ip']);
  }

  /**
   * Validate Cloudflare headers for consistency and authenticity
   */
  private validateCloudflareHeaders(headers: CloudflareHeaders): {
    isValid: boolean;
    errors: string[];
  } {
    const errors: string[] = [];

    // Validate CF-Ray format (should be hex-datacenter)
    const cfRay = headers['cf-ray'];
    if (cfRay && !/^[a-f0-9]+-[A-Z]{3}$/.test(cfRay)) {
      errors.push('Invalid CF-Ray header format');
    }

    // Validate CF-Connecting-IP is a valid IP
    const cfIP = headers['cf-connecting-ip'];
    if (cfIP && !this.isValidIP(cfIP)) {
      errors.push('Invalid CF-Connecting-IP header');
    }

    // Validate CF-Visitor if present
    const cfVisitor = headers['cf-visitor'];
    if (cfVisitor) {
      try {
        const visitor = JSON.parse(cfVisitor);
        if (!visitor.scheme || !['http', 'https'].includes(visitor.scheme)) {
          errors.push('Invalid CF-Visitor scheme');
        }
      } catch {
        errors.push('Invalid CF-Visitor JSON format');
      }
    }

    return {
      isValid: errors.length === 0,
      errors,
    };
  }

  /**
   * Extract subdomain from request hostname
   */
  private extractSubdomain(req: Request): string | undefined {
    const host = req.get('host');
    if (!host) return undefined;

    // Remove port if present
    const hostname = host.split(':')[0];
    const parts = hostname.split('.');

    // If we have at least 3 parts (subdomain.domain.tld), extract subdomain
    if (parts.length >= 3) {
      return parts[0];
    }

    return undefined;
  }

  /**
   * Validate subdomain-specific access permissions
   */
  private validateSubdomainAccess(
    subdomain: string,
    req: Request
  ): { isValid: boolean; errors: string[]; warnings: string[] } {
    const errors: string[] = [];
    const warnings: string[] = [];

    // Check if subdomain is in trusted list
    if (this.options.trustedSubdomains.length > 0) {
      if (!this.options.trustedSubdomains.includes(subdomain)) {
        errors.push(`Subdomain '${subdomain}' not in trusted list`);
        return { isValid: false, errors, warnings };
      }
    }

    // Validate subdomain format (should match user pattern)
    if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(subdomain)) {
      errors.push('Invalid subdomain format');
      return { isValid: false, errors, warnings };
    }

    // Check path matches subdomain expectation
    const path = req.path;

    if (!path.startsWith(`/${subdomain}/`) && !path.startsWith('/oauth/')) {
      warnings.push(`Path '${path}' doesn't match subdomain '${subdomain}' pattern`);
    }

    return { isValid: true, errors, warnings };
  }

  /**
   * Get client IP from direct connection
   */
  private getDirectClientIP(req: Request): string {
    const forwarded = req.get('x-forwarded-for');
    if (forwarded) {
      return forwarded.split(',')[0].trim();
    }

    return req.ip || req.connection.remoteAddress || 'unknown';
  }

  /**
   * Simple IP address validation
   */
  private isValidIP(ip: string): boolean {
    // IPv4 regex
    const ipv4Regex =
      /^(?:(?:25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?)\.){3}(?:25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?)$/;

    // IPv6 regex (simplified)
    const ipv6Regex = /^(?:[0-9a-fA-F]{1,4}:){7}[0-9a-fA-F]{1,4}$|^::1$|^::$/;

    return ipv4Regex.test(ip) || ipv6Regex.test(ip);
  }

  /**
   * Configure security options
   */
  setOptions(options: Partial<CloudflareSecurityOptions>): void {
    this.options = { ...this.options, ...options };
  }

  /**
   * Add trusted subdomain
   */
  addTrustedSubdomain(subdomain: string): void {
    if (!this.options.trustedSubdomains.includes(subdomain)) {
      this.options.trustedSubdomains.push(subdomain);
    }
  }

  /**
   * Remove trusted subdomain
   */
  removeTrustedSubdomain(subdomain: string): void {
    const index = this.options.trustedSubdomains.indexOf(subdomain);
    if (index !== -1) {
      this.options.trustedSubdomains.splice(index, 1);
    }
  }

  /**
   * Get current security statistics
   */
  getSecurityStats(): {
    enforceCloudflareOrigin: boolean;
    allowDirectAccess: boolean;
    trustedSubdomains: string[];
    validationEnabled: boolean;
  } {
    return {
      enforceCloudflareOrigin: this.options.enforceCloudflareOrigin,
      allowDirectAccess: this.options.allowDirectAccess,
      trustedSubdomains: [...this.options.trustedSubdomains],
      validationEnabled: this.options.validateSubdomainAccess,
    };
  }
}

/**
 * Factory function for creating security middleware
 */
export function createCloudflareSecurityMiddleware(options: CloudflareSecurityOptions = {}) {
  const middleware = new CloudflareSecurityMiddleware(options);
  return middleware.middleware();
}

/**
 * Pre-configured middleware for development (allows direct access)
 */
export function createDevelopmentSecurityMiddleware() {
  return createCloudflareSecurityMiddleware({
    allowDirectAccess: true,
    enforceCloudflareOrigin: false,
    debugMode: true,
    validateSubdomainAccess: false,
  });
}

/**
 * Pre-configured middleware for production (strict Cloudflare enforcement)
 */
export function createProductionSecurityMiddleware(trustedSubdomains: string[] = []) {
  return createCloudflareSecurityMiddleware({
    enforceCloudflareOrigin: true,
    allowDirectAccess: false,
    trustedSubdomains,
    debugMode: false,
    validateSubdomainAccess: true,
  });
}

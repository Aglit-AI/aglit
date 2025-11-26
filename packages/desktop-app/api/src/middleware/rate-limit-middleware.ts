/**
 * Rate Limiting Middleware
 *
 * Provides configurable rate limiting for API endpoints to prevent abuse.
 * Uses in-memory storage for rate limit tracking.
 */

import { Request, Response, NextFunction } from 'express';

/**
 * Simple in-memory rate limiter
 */
interface RateLimitEntry {
  count: number;
  resetTime: number;
}

const rateLimitStore = new Map<string, RateLimitEntry>();

/**
 * Rate limit configuration
 */
export interface RateLimitConfig {
  /**
   * Maximum number of requests allowed in the time window
   */
  maxRequests: number;

  /**
   * Time window in milliseconds
   */
  windowMs: number;

  /**
   * Key generator function (default: uses IP address)
   */
  keyGenerator?: (req: Request) => string;

  /**
   * Custom message when rate limit is exceeded
   */
  message?: string;

  /**
   * Skip function to bypass rate limiting for certain requests
   */
  skip?: (req: Request) => boolean;
}

/**
 * Default key generator using IP address
 */
const defaultKeyGenerator = (req: Request): string => {
  // Try to get real IP from various headers (for proxied requests)
  const forwardedFor = req.headers['x-forwarded-for'];
  if (forwardedFor) {
    const ips = Array.isArray(forwardedFor) ? forwardedFor[0] : forwardedFor;
    return ips.split(',')[0].trim();
  }

  const realIp = req.headers['x-real-ip'];
  if (realIp) {
    return Array.isArray(realIp) ? realIp[0] : realIp;
  }

  return req.ip || req.socket.remoteAddress || 'unknown';
};

/**
 * Clean up expired entries periodically
 */
setInterval(() => {
  const now = Date.now();
  for (const [key, entry] of rateLimitStore.entries()) {
    if (entry.resetTime < now) {
      rateLimitStore.delete(key);
    }
  }
}, 60000); // Clean up every minute

/**
 * Create rate limiting middleware
 *
 * @param config Rate limit configuration
 * @returns Express middleware function
 */
export function createRateLimitMiddleware(config: RateLimitConfig) {
  const {
    maxRequests,
    windowMs,
    keyGenerator = defaultKeyGenerator,
    message = 'Too many requests. Please try again later.',
    skip,
  } = config;

  return (_req: Request, _res: Response, next: NextFunction) => {
    // Rate limiting disabled for development
    // TODO: Re-enable rate limiting for production
    return next();

    /* Rate limiting logic - currently disabled
    // Skip rate limiting if skip function returns true
    if (skip?.(req)) {
      return next();
    }

    const key = keyGenerator(req);
    const now = Date.now();

    let entry = rateLimitStore.get(key);

    // Create new entry if doesn't exist or has expired
    if (!entry || entry.resetTime < now) {
      entry = {
        count: 0,
        resetTime: now + windowMs,
      };
      rateLimitStore.set(key, entry);
    }

    // Increment request count
    entry.count++;

    // Set rate limit headers
    const remaining = Math.max(0, maxRequests - entry.count);
    const resetTime = Math.ceil(entry.resetTime / 1000);

    res.setHeader('X-RateLimit-Limit', maxRequests);
    res.setHeader('X-RateLimit-Remaining', remaining);
    res.setHeader('X-RateLimit-Reset', resetTime);

    // Check if limit exceeded
    if (entry.count > maxRequests) {
      const retryAfter = Math.ceil((entry.resetTime - now) / 1000);
      res.setHeader('Retry-After', retryAfter);

      console.warn(`⚠️ [RateLimit] Rate limit exceeded for key: ${key} (${entry.count}/${maxRequests})`);

      return res.status(429).json({
        error: 'Too Many Requests',
        message,
        retryAfter,
      });
    }

    next();
    */
  };
}

/**
 * Preset rate limiters for common use cases
 */

/**
 * Strict rate limiter for sensitive operations (10 requests per minute)
 */
export const strictRateLimit = createRateLimitMiddleware({
  maxRequests: 10,
  windowMs: 60 * 1000, // 1 minute
  message: 'Too many requests. Please wait before trying again.',
});

/**
 * Standard rate limiter for API endpoints (60 requests per minute)
 */
export const standardRateLimit = createRateLimitMiddleware({
  maxRequests: 60,
  windowMs: 60 * 1000, // 1 minute
});

/**
 * Lenient rate limiter for public endpoints (100 requests per minute)
 */
export const lenientRateLimit = createRateLimitMiddleware({
  maxRequests: 100,
  windowMs: 60 * 1000, // 1 minute
});

/**
 * Rate limiter for authentication endpoints (5 requests per 5 minutes)
 */
export const authRateLimit = createRateLimitMiddleware({
  maxRequests: 5,
  windowMs: 5 * 60 * 1000, // 5 minutes
  message: 'Too many authentication attempts. Please try again later.',
});

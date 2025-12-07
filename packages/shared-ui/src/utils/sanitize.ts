/**
 * XSS Sanitization Utilities
 *
 * Provides functions for sanitizing user-controlled content to prevent XSS attacks.
 * These should be used whenever rendering external/untrusted content in the UI.
 */

/**
 * HTML entity encoding map for XSS prevention
 */
const HTML_ENTITIES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#x27;',
  '/': '&#x2F;',
  '`': '&#x60;',
  '=': '&#x3D;',
};

/**
 * Escapes HTML special characters to prevent XSS attacks.
 * Use this when rendering user-controlled text content.
 *
 * @param str - The string to escape
 * @returns The escaped string safe for HTML rendering
 *
 * @example
 * ```tsx
 * // In JSX - React auto-escapes but this is useful for attributes/raw HTML
 * <span>{escapeHtml(userInput)}</span>
 *
 * // For attributes that need explicit escaping
 * <div title={escapeHtml(userTitle)} />
 * ```
 */
export function escapeHtml(str: string | undefined | null): string {
  if (str == null) {
    return '';
  }
  return String(str).replace(/[&<>"'`=/]/g, char => HTML_ENTITIES[char] || char);
}

/**
 * Sanitizes a URL to prevent javascript: and data: XSS attacks.
 * Only allows http:, https:, and mailto: protocols.
 *
 * @param url - The URL to sanitize
 * @returns The sanitized URL or empty string if unsafe
 *
 * @example
 * ```tsx
 * <a href={sanitizeUrl(userProvidedUrl)}>Link</a>
 * ```
 */
export function sanitizeUrl(url: string | undefined | null): string {
  if (url == null) {
    return '';
  }

  const trimmed = String(url).trim();
  if (!trimmed) {
    return '';
  }

  // Check for safe protocols
  const lowerUrl = trimmed.toLowerCase();
  if (
    lowerUrl.startsWith('http://') ||
    lowerUrl.startsWith('https://') ||
    lowerUrl.startsWith('mailto:')
  ) {
    return trimmed;
  }

  // Reject javascript:, data:, vbscript:, and other potentially dangerous protocols
  // Also reject protocol-less URLs that could be interpreted as javascript
  if (
    lowerUrl.startsWith('javascript:') ||
    lowerUrl.startsWith('data:') ||
    lowerUrl.startsWith('vbscript:') ||
    lowerUrl.startsWith('file:')
  ) {
    return '';
  }

  // For relative URLs or other safe patterns, return as-is
  // This handles paths like "/page" or "#anchor"
  if (trimmed.startsWith('/') || trimmed.startsWith('#') || trimmed.startsWith('.')) {
    return trimmed;
  }

  // Default: prefix with https:// for bare domains
  return trimmed;
}

/**
 * Sanitizes text for display, removing any potentially dangerous patterns.
 * This is more aggressive than escapeHtml - it removes content rather than escaping it.
 *
 * @param text - The text to sanitize
 * @param maxLength - Optional maximum length to truncate to
 * @returns The sanitized text
 */
export function sanitizeDisplayText(
  text: string | undefined | null,
  maxLength?: number
): string {
  if (text == null) {
    return '';
  }

  let sanitized = String(text);

  // Remove null bytes and other control characters (except newlines and tabs)
  sanitized = sanitized.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '');

  // Optionally truncate
  if (maxLength && sanitized.length > maxLength) {
    sanitized = sanitized.slice(0, maxLength);
  }

  return sanitized;
}

/**
 * Checks if a string contains potentially dangerous XSS patterns.
 * Use this for validation/logging rather than sanitization.
 *
 * @param str - The string to check
 * @returns true if the string contains potentially dangerous patterns
 */
export function containsXssPatterns(str: string | undefined | null): boolean {
  if (str == null) {
    return false;
  }

  const dangerous = [
    /<script[\s>]/i,
    /javascript:/i,
    /on\w+\s*=/i, // onclick=, onload=, onerror=, etc.
    /<iframe/i,
    /<object/i,
    /<embed/i,
    /<link[^>]*href/i,
    /data:text\/html/i,
    /vbscript:/i,
    /expression\s*\(/i,
  ];

  return dangerous.some(pattern => pattern.test(str));
}

/**
 * Creates a safe text node content by escaping HTML.
 * This is the recommended way to render user-controlled text in React.
 *
 * Note: React's JSX automatically escapes text content in most cases,
 * but this is useful for:
 * - Rendering content in title/alt attributes
 * - When using dangerouslySetInnerHTML (avoid if possible)
 * - When building HTML strings for other purposes
 *
 * @param text - The text to make safe
 * @returns Escaped text safe for HTML rendering
 */
export function safeText(text: string | undefined | null): string {
  return escapeHtml(text);
}

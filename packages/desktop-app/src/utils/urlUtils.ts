/**
 * Truncates a URL in the middle while preserving important parts
 * @param url - The URL to truncate
 * @param maxLength - Maximum length of the displayed URL (default: 50)
 * @returns Truncated URL with ellipsis in the middle
 */
export function truncateUrl(url: string, maxLength: number = 50): string {
  if (url.length <= maxLength) {
    return url;
  }

  // Try to preserve protocol and domain
  const urlObj = new URL(url);
  const protocol = urlObj.protocol;
  const domain = urlObj.hostname;
  const path = urlObj.pathname + urlObj.search + urlObj.hash;

  const protocolDomain = `${protocol}//${domain}`;

  // If even the protocol + domain is too long, truncate domain
  if (protocolDomain.length > maxLength - 3) {
    const availableLength = maxLength - protocol.length - 5; // "://" + "..." = 5
    const truncatedDomain = domain.substring(0, availableLength);
    return `${protocol}//${truncatedDomain}...`;
  }

  // Calculate remaining space for path
  const remainingLength = maxLength - protocolDomain.length - 3; // 3 for "..."

  if (remainingLength <= 0) {
    return `${protocolDomain}...`;
  }

  // If path fits, return full URL
  if (path.length <= remainingLength) {
    return url;
  }

  // Truncate path from the middle
  const halfLength = Math.floor(remainingLength / 2);
  const pathStart = path.substring(0, halfLength);
  const pathEnd = path.substring(path.length - halfLength);

  return `${protocolDomain}${pathStart}...${pathEnd}`;
}

/**
 * Copies text to clipboard
 * @param text - Text to copy
 * @returns Promise that resolves when copy is complete
 */
export async function copyToClipboard(text: string): Promise<void> {
  if (!text) return;

  if (navigator?.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
    } catch (error) {
      console.error('Failed to copy text:', error);
      throw error;
    }
  } else {
    throw new Error('Clipboard API not available');
  }
}
/**
 * Truncates a URL in the middle while preserving important parts
 * @param url - The URL to truncate
 * @param maxLength - Maximum length of the displayed URL (default: 50)
 * @returns Truncated URL with ellipsis in the middle, ensuring aglit.ai domain is visible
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

  // For aglit.ai MCP endpoints, prioritize showing domain ending
  if (domain.includes('aglit.ai')) {
    const importantSuffix = '.aglit.ai';
    const protocolPrefix = `${protocol}//`;

    // If we can't fit the important parts, just truncate the domain in the middle
    if (protocolPrefix.length + importantSuffix.length + 3 > maxLength) {
      // Fallback to domain truncation
      const availableLength = maxLength - protocolPrefix.length - 3;
      const truncatedDomain = domain.substring(0, availableLength);
      return `${protocolPrefix}${truncatedDomain}...`;
    }

    // Calculate how much of the subdomain hash we can show
    const availableForHash = maxLength - protocolPrefix.length - importantSuffix.length - 3; // 3 for "..."

    if (availableForHash <= 0) {
      return `${protocolPrefix}...${importantSuffix}`;
    }

    // Extract subdomain hash (everything before .aglit.ai)
    const subdomainHash = domain.split('.aglit.ai')[0];

    if (subdomainHash.length <= availableForHash) {
      return url; // Full URL fits
    }

    // Truncate the subdomain hash in the middle
    const hashStart = subdomainHash.substring(0, Math.floor(availableForHash / 2));
    const hashEnd = subdomainHash.substring(
      subdomainHash.length - Math.floor(availableForHash / 2)
    );

    return `${protocolPrefix}${hashStart}...${hashEnd}${importantSuffix}`;
  }

  // Fallback to original logic for non-aglit.ai URLs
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
 * Copies text to clipboard and shows a toast notification
 * @param text - Text to copy
 * @returns Promise that resolves when copy is complete
 */
export async function copyToClipboard(text: string): Promise<void> {
  if (!text) return;

  if (navigator?.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);

      // Show toast notification
      const { useToastStore } = await import('../hooks/useToast');
      useToastStore.getState().addToast('Copied to clipboard', 'success', 2000);
    } catch (error) {
      console.error('Failed to copy text:', error);

      // Show error toast
      const { useToastStore } = await import('../hooks/useToast');
      useToastStore.getState().addToast('Failed to copy', 'error', 2000);

      throw error;
    }
  } else {
    throw new Error('Clipboard API not available');
  }
}

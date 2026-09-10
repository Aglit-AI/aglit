import { createDesktopClient } from '@aglit-ai/sdk';
import * as fs from 'fs';

/** Admission uses explicit HTTP so an older ambient SDK cannot reroute to the baseline. */
export function createCandidateDesktopClient(configPath: string, mainPort: number) {
  if (!Number.isInteger(mainPort) || mainPort < 1 || mainPort > 65535) {
    throw new Error('Invalid candidate HTTP port');
  }
  const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  const baseUrl = `http://127.0.0.1:${mainPort}`;
  if (config.httpBaseUrl !== baseUrl || config.httpFallbackDisabled !== true ||
      typeof config.token !== 'string' || !config.token.trim()) {
    throw new Error('Candidate HTTP client requires its private pinned SDK credential');
  }
  return createDesktopClient({
    baseUrl,
    headers: { 'x-aglit-sdk-authorization': config.token },
  });
}

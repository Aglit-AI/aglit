import { useEffect, useState } from 'react';

import { detectCustomerDownloadPlatform } from '../lib/customerPlatform';

const HOST_RELEASE_REPOSITORY = 'Aglit-AI/host-app-release';
const HOST_RELEASES_URL = `https://github.com/${HOST_RELEASE_REPOSITORY}/releases`;

export const CUSTOMER_DOWNLOAD_SUPPORT_CAPTION = 'Only Available on Apple Silicon and Windows 11';

export type CustomerDownloadState =
  | { kind: 'checking' | 'unsupported' | 'unavailable' | 'error' }
  | { kind: 'ready'; platform: 'mac' | 'windows'; url: string; fileName?: string };

export function customerDownloadCaption(state: CustomerDownloadState): string | null {
  switch (state.kind) {
    case 'unsupported': return CUSTOMER_DOWNLOAD_SUPPORT_CAPTION;
    case 'checking': return 'Checking download availability…';
    case 'unavailable': return 'Download is not available yet. Please check again soon.';
    case 'error': return 'Download is temporarily unavailable. Please try again later.';
    case 'ready': return null;
  }
}

/** The public releases page remains available while native assets are published. */
export function useCustomerDownload(): CustomerDownloadState {
  const [state, setState] = useState<CustomerDownloadState>({ kind: 'checking' });
  useEffect(() => {
    let active = true;
    let controller: AbortController | undefined;
    let pending = false;
    let timeout: number | undefined;
    const load = async () => {
      if (!active || pending) return;
      pending = true;
      const currentController = new AbortController();
      controller = currentController;
      const signal = currentController.signal;
      const requestTimeout = window.setTimeout(() => currentController.abort(), 15000);
      timeout = requestTimeout;
      const request = (url: string) => fetch(url, { credentials: 'omit', cache: 'no-store', signal });
      try {
        const platform = await detectCustomerDownloadPlatform();
        if (!active) return;
        if (platform !== 'mac-arm64' && platform !== 'windows') {
          setState({ kind: 'unsupported' });
          return;
        }
        const target = platform === 'windows' ? 'windows' : 'mac';
        // Match the old Download behavior: a missing asset or GitHub rate limit
        // opens the repository's release page rather than disabling the link.
        if (active) setState({ kind: 'ready', platform: target, url: HOST_RELEASES_URL });
        try {
          const response = await request(`https://api.github.com/repos/${HOST_RELEASE_REPOSITORY}/releases?per_page=20`);
          if (!response.ok) return;
          const releases: unknown = await response.json();
          if (!Array.isArray(releases) || releases.length > 20) return;
          for (const release of releases) {
            if (!release || typeof release !== 'object' || release.draft !== false || release.prerelease !== false ||
                typeof release.tag_name !== 'string' || !/^v\d+\.\d+\.\d+$/.test(release.tag_name) ||
                typeof release.published_at !== 'string' || !Number.isFinite(Date.parse(release.published_at)) || !Array.isArray(release.assets)) continue;
            // The native publisher uploads this platform's receipt last.
            const receiptName = `github-release-${target === 'windows' ? 'win' : 'mac'}.json`;
            if (release.assets.filter((asset: unknown) => asset && typeof asset === 'object' &&
              'name' in asset && asset.name === receiptName && 'state' in asset && asset.state === 'uploaded' &&
              'size' in asset && Number.isSafeInteger(asset.size) && (asset.size as number) > 0 && (asset.size as number) <= 65536).length !== 1) continue;
            const version = release.tag_name.slice(1);
            const fileName = `Aglit.Customer-${version}-${target === 'windows' ? 'windows-x64.exe' : 'mac-arm64.dmg'}`;
            const assets = release.assets.filter((asset: unknown) => asset && typeof asset === 'object' &&
              'name' in asset && asset.name === fileName && 'state' in asset && asset.state === 'uploaded' &&
              'size' in asset && Number.isSafeInteger(asset.size) && (asset.size as number) > 0);
            if (assets.length !== 1) continue;
            if (active) setState({ kind: 'ready', platform: target, fileName,
              url: `${HOST_RELEASES_URL}/download/${release.tag_name}/${encodeURIComponent(fileName)}` });
            return;
          }
        } catch { /* The fixed public release-page fallback stays usable. */ }
      } catch {
        if (active) setState({ kind: 'error' });
      } finally {
        window.clearTimeout(requestTimeout);
        timeout = undefined;
        pending = false;
      }
    };
    void load();
    const interval = window.setInterval(() => { void load(); }, 300000);
    return () => {
      active = false;
      window.clearInterval(interval);
      window.clearTimeout(timeout);
      controller?.abort();
    };
  }, []);
  return state;
}

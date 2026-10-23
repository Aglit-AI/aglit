import { useEffect, useState } from 'react';
import type { components } from '@aglit-ai/types/generated/public-api-types';

import { API_BASE_URL } from '../config';

import { detectCustomerDownloadPlatform } from '../lib/customerPlatform';

const HOST_RELEASE_REPOSITORY = 'Aglit-AI/host-app-release';
const HOST_RELEASES_URL = `https://github.com/${HOST_RELEASE_REPOSITORY}/releases`;

export const CUSTOMER_DOWNLOAD_SUPPORT_CAPTION = 'Available on Apple Silicon Macs and Windows 11 Pro';

export type CustomerDownloadState =
  | { kind: 'checking' | 'unsupported' | 'unavailable' | 'error' }
  | { kind: 'ready'; platform: 'mac' | 'windows'; url: string; fileName: string };

export function customerDownloadCaption(state: CustomerDownloadState): string | null {
  switch (state.kind) {
    case 'unsupported': return CUSTOMER_DOWNLOAD_SUPPORT_CAPTION;
    case 'checking': return 'Checking download availability…';
    case 'unavailable': return 'Download is not available yet. Please check again soon.';
    case 'error': return 'Download is temporarily unavailable. Please try again later.';
    case 'ready': return state.platform === 'windows' ? 'Requires Windows 11 Pro.' : null;
  }
}

/** Enable Download only when it points directly to a published native installer. */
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
        const response = await request(`${API_BASE_URL.replace(/\/$/, '')}/downloads/customer/${target}`);
        if (response.status === 404) {
          if (active) setState({ kind: 'unavailable' });
          return;
        }
        if (!response.ok) throw new Error('Installer lookup unavailable');
        const value: unknown = await response.json();
        if (!value || typeof value !== 'object' || Array.isArray(value) ||
            Object.keys(value).sort().join(',') !== 'assets,platform,success,tagName')
          throw new Error('Invalid installer metadata');
        const release = value as components['schemas']['PublicCustomerDownload'] |
          components['schemas']['PublicCustomerWindowsDownload'];
        if (release.success !== true || release.platform !== (target === 'windows' ? 'win' : 'mac') ||
            typeof release.tagName !== 'string' || !/^v\d+\.\d+\.\d+$/.test(release.tagName) ||
            !Array.isArray(release.assets) || release.assets.length !== 2)
          throw new Error('Invalid installer metadata');
        const version = release.tagName.slice(1);
        const fileName = `Aglit.Customer-${version}-${target === 'windows' ? 'windows-x64.exe' : 'mac-arm64.dmg'}`;
        const manifestName = target === 'windows' ? 'customer-installer-windows.json' : 'customer-installer.json';
        const expectedNames = new Set([fileName, manifestName]);
        for (const asset of release.assets) {
          if (!asset || typeof asset !== 'object' || Array.isArray(asset) ||
              Object.keys(asset).sort().join(',') !== 'contentType,name,size' ||
              typeof asset.name !== 'string' || !expectedNames.delete(asset.name) ||
              !Number.isSafeInteger(asset.size) || asset.size <= 0 ||
              typeof asset.contentType !== 'string' || !asset.contentType.trim())
            throw new Error('Invalid installer metadata');
        }
        if (active) setState({ kind: 'ready', platform: target, fileName,
          url: `${HOST_RELEASES_URL}/download/${release.tagName}/${encodeURIComponent(fileName)}` });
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

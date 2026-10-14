import { useEffect, useState } from 'react';

import { API_BASE_URL } from '../config';
import { customerReleaseUrl, readCustomerInstaller, type CustomerInstaller } from '../lib/customerInstaller';
import { detectCustomerDownloadPlatform } from '../lib/customerPlatform';

export const CUSTOMER_DOWNLOAD_SUPPORT_CAPTION = 'Only Available on Apple Silicon and Windows 11';

export type CustomerDownloadState =
  | { kind: 'checking' | 'unsupported' | 'unavailable' | 'error' }
  | { kind: 'ready'; installer: CustomerInstaller; url: string };

export function customerDownloadCaption(state: CustomerDownloadState): string | null {
  switch (state.kind) {
    case 'unsupported': return CUSTOMER_DOWNLOAD_SUPPORT_CAPTION;
    case 'checking': return 'Checking download availability…';
    case 'unavailable': return 'Download is not available yet. Please check again soon.';
    case 'error': return 'Download is temporarily unavailable. Please try again later.';
    case 'ready': return null;
  }
}

/** Public release discovery never signs in or accepts an asset-provided URL. */
export function useCustomerDownload(): CustomerDownloadState {
  const [state, setState] = useState<CustomerDownloadState>({ kind: 'checking' });
  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 15000);
    const request = (url: string) => fetch(url, {
      credentials: 'omit', cache: 'no-store', signal: controller.signal,
    });
    const load = async () => {
      try {
        const platform = await detectCustomerDownloadPlatform();
        if (!active) return;
        if (platform !== 'mac-arm64' && platform !== 'windows') {
          setState({ kind: 'unsupported' });
          return;
        }
        const target = platform === 'windows' ? 'windows' : 'mac';
        const manifestName = target === 'windows' ? 'customer-installer-windows.json' : 'customer-installer.json';
        const metadataResponse = await request(customerReleaseUrl(API_BASE_URL, undefined, undefined, target));
        if (metadataResponse.status === 404) {
          if (active) setState({ kind: 'unavailable' });
          return;
        }
        if (!metadataResponse.ok) throw new Error('Customer release unavailable');
        const metadata: unknown = await metadataResponse.json();
        if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) {
          if (active) setState({ kind: 'unavailable' });
          return;
        }
        const release = metadata as { assets?: unknown; tagName?: unknown };
        if (!Array.isArray(release.assets) || release.assets.length !== 2 ||
            release.assets.filter(asset => asset && typeof asset === 'object' && asset.name === manifestName).length !== 1 ||
            typeof release.tagName !== 'string' || !/^v\d+\.\d+\.\d+$/.test(release.tagName)) {
          if (active) setState({ kind: 'unavailable' });
          return;
        }
        const manifestResponse = await request(customerReleaseUrl(API_BASE_URL, manifestName, release.tagName, target));
        if (manifestResponse.status === 404) {
          if (active) setState({ kind: 'unavailable' });
          return;
        }
        if (!manifestResponse.ok) throw new Error('Customer manifest unavailable');
        const installer = readCustomerInstaller(await manifestResponse.json(), metadata, target);
        if (active) setState(installer ? {
          kind: 'ready', installer,
          url: customerReleaseUrl(API_BASE_URL, installer.fileName, 'v' + installer.version, target),
        } : { kind: 'unavailable' });
      } catch {
        if (active) setState({ kind: 'error' });
      } finally {
        window.clearTimeout(timeout);
      }
    };
    void load();
    return () => {
      active = false;
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, []);
  return state;
}

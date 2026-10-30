import { useEffect, useState } from 'react';
import type { components } from '@aglit-ai/types/generated/public-api-types';
import { customerHostStore } from '../../../host-setup-shared/src/contracts/customer-host-store.cjs';
import { API_BASE_URL } from '../config';
import { detectCustomerDownloadPlatform } from '../lib/customerPlatform';

export const CUSTOMER_DOWNLOAD_SUPPORT_CAPTION = 'Available on Apple Silicon Macs and Windows 11 Pro';
export type CustomerDownloadState =
  | { kind: 'checking' | 'unsupported' | 'unavailable' | 'error' }
  | { kind: 'store'; platform: 'ios' | 'android'; url: string }
  | { kind: 'ready'; platform: 'mac' | 'windows'; url: string };

export function customerDownloadCaption(state: CustomerDownloadState): string | null {
  switch (state.kind) {
    case 'unsupported': return CUSTOMER_DOWNLOAD_SUPPORT_CAPTION;
    case 'checking': return 'Checking store availability…';
    case 'unavailable': return 'Coming to the Mac App Store and Microsoft Store.';
    case 'error': return 'Store availability could not be checked. Please try again later.';
    case 'store': return null;
    case 'ready': return state.platform === 'windows' ? 'Requires Windows 11 Pro.' : null;
  }
}

/** Only enable a public store destination after its publication is confirmed. */
export function useCustomerDownload(): CustomerDownloadState {
  const [state, setState] = useState<CustomerDownloadState>({ kind: 'checking' });
  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 15000);
    const load = async () => {
      try {
        const detected = await detectCustomerDownloadPlatform();
        if (!active) return;
        if (detected === 'ios' || detected === 'android') {
          setState({ kind: 'store', platform: detected, url: detected === 'ios'
            ? 'https://apps.apple.com/us/app/aglit-ai/id6754395814'
            : 'https://play.google.com/store/apps/details?id=ai.aglit.mobile' });
          return;
        }
        if (detected !== 'mac-arm64' && detected !== 'windows') {
          setState({ kind: 'unsupported' });
          return;
        }
        const platform = detected === 'windows' ? 'windows' : 'mac';
        const response = await fetch(`${API_BASE_URL.replace(/\/$/, '')}/downloads/customer/${platform}`,
          { credentials: 'omit', cache: 'no-store', signal: controller.signal });
        if (!response.ok) throw new Error('Store lookup unavailable');
        const value: components['schemas']['PublicCustomerStoreDownload'] = await response.json();
        if (!value || typeof value !== 'object' || Array.isArray(value) ||
            Object.keys(value).sort().join(',') !== 'available,platform,storeUrl,success' ||
            value.success !== true || value.platform !== platform || typeof value.available !== 'boolean' ||
            value.storeUrl !== customerHostStore(platform).storeUrl) throw new Error('Invalid store destination');
        if (active) setState(value.available ? { kind: 'ready', platform, url: value.storeUrl } : { kind: 'unavailable' });
      } catch {
        if (active) setState({ kind: 'error' });
      } finally {
        window.clearTimeout(timeout);
      }
    };
    void load();
    return () => { active = false; window.clearTimeout(timeout); controller.abort(); };
  }, []);
  return state;
}

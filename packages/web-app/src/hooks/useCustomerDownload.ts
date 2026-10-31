import { useEffect, useState } from 'react';
import { customerHostStore } from '@aglit-ai/host-setup-shared/customer-host-store';

export const CUSTOMER_DOWNLOAD_SUPPORT_CAPTION = 'Available on Apple Silicon Macs and Windows 11 Pro';
export type CustomerDownloadState =
  | { kind: 'checking' | 'unsupported' }
  | { kind: 'store'; platform: 'ios' | 'android'; url: string }
  | { kind: 'ready'; platform: 'mac' | 'windows'; url: string };

export function customerDownloadCaption(state: CustomerDownloadState): string | null {
  switch (state.kind) {
    case 'unsupported': return CUSTOMER_DOWNLOAD_SUPPORT_CAPTION;
    case 'checking': return 'Detecting your platform…';
    case 'store': return null;
    case 'ready': return state.platform === 'windows' ? 'Requires Windows 11 Pro.' : null;
  }
}

/** Select a store listing; the store determines installation compatibility. */
export const CUSTOMER_STORE_LINKS = {
  mac: customerHostStore('mac').storeUrl,
  windows: customerHostStore('windows').storeUrl,
  ios: 'https://apps.apple.com/us/app/aglit-ai/id6754395814',
  android: 'https://play.google.com/store/apps/details?id=ai.aglit.mobile',
};

export function useCustomerDownload(): CustomerDownloadState {
  const [state, setState] = useState<CustomerDownloadState>({ kind: 'checking' });
  useEffect(() => {
    const agent = navigator.userAgent;
    const platform = /iPhone|iPad|iPod/i.test(agent) ||
      (navigator.maxTouchPoints > 1 && navigator.platform === 'MacIntel') ? 'ios'
      : /Android/i.test(agent) ? 'android'
      : /Windows/i.test(agent) ? 'windows'
      : /Macintosh|Mac OS X/i.test(agent) ? 'mac' : null;
    setState(platform === null ? { kind: 'unsupported' }
      : platform === 'ios' || platform === 'android'
        ? { kind: 'store', platform, url: CUSTOMER_STORE_LINKS[platform] }
        : { kind: 'ready', platform, url: CUSTOMER_STORE_LINKS[platform] });
  }, []);
  return state;
}

import { publicWebUrl } from '../publicWebEnvironment';
import { useEffect, useState } from 'react';
import { customerHostStore } from '@aglit-ai/host-setup-shared/customer-host-store';

export const CUSTOMER_DOWNLOAD_SUPPORT_CAPTION = 'Available on Apple Silicon Macs and Windows 11 Pro';
export const DESKTOP_SETUP_URL = '/docs/';
export type CustomerDownloadState =
  | { kind: 'checking' | 'unsupported' }
  | { kind: 'guide'; platform: 'mac' | 'windows'; url: string }
  | { kind: 'store'; platform: 'ios' | 'android'; url: string }
  | { kind: 'ready'; platform: 'mac' | 'windows'; url: string };

export function customerDownloadCaption(state: CustomerDownloadState): string | null {
  switch (state.kind) {
    case 'unsupported': return CUSTOMER_DOWNLOAD_SUPPORT_CAPTION;
    case 'checking': return 'Detecting your platform…';
    case 'guide':
    case 'store': return null;
    case 'ready': return state.platform === 'windows' ? 'Requires Windows 11 Pro.' : null;
  }
}

/** Resolve the public desktop downloads and mobile store links. */
const macHostStore = customerHostStore('mac');
export const CUSTOMER_STORE_LINKS = {
  mac: publicWebUrl('VITE_MAC_DOWNLOAD_URL', macHostStore.available ? macHostStore.storeUrl : ''),
  windows: publicWebUrl('VITE_WINDOWS_DOWNLOAD_URL', ''),
  ios: publicWebUrl('VITE_IOS_DOWNLOAD_URL', 'https://apps.apple.com/app/id6754395814'),
  android: publicWebUrl('VITE_ANDROID_DOWNLOAD_URL', 'https://play.google.com/store/apps/details?id=ai.aglit.mobile'),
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
    if ((platform === 'mac' || platform === 'windows') && !CUSTOMER_STORE_LINKS[platform]) {
      setState({ kind: 'guide', platform, url: DESKTOP_SETUP_URL });
      return;
    }
    setState(platform === null ? { kind: 'unsupported' }
      : platform === 'ios' || platform === 'android'
        ? { kind: 'store', platform, url: CUSTOMER_STORE_LINKS[platform] }
        : { kind: 'ready', platform, url: CUSTOMER_STORE_LINKS[platform] });
  }, []);
  return state;
}

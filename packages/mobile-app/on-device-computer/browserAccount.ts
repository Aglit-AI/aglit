import {readMobileAccountServer} from '../config/accountServerSelection';
import type { createBrowserNativeSessionBridge } from './browserNativeSessionBridge';
import { getRemoteSurfaceHostUrl } from '../config/mobileRuntimeConfig';
import { createContext } from 'react';

export const DEFAULT_BROWSER_HOME = getRemoteSurfaceHostUrl().replace(/\/+$/, '') + '/';
/** Credentials may only be seeded into the app's explicitly trusted console. */
export function browserAccountOrigin(value: string): string | undefined {
  try {
    const origin = new URL(value).origin;
    return ['https://console.aglit.ai', 'https://console.aglit.app',readMobileAccountServer().origin].includes(origin) ? origin : undefined;
  } catch { return undefined; }
}

/** Supplied only by the authenticated native app, never by browser content/tools. */
export const BrowserAccount = createContext<Readonly<{
  account: string;
  origin?: string;
  cookies: Record<string, string>;
  sessionBridge?: ReturnType<typeof createBrowserNativeSessionBridge>;
}> | null>(null);

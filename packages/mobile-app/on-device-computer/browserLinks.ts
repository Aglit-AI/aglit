import { Linking, NativeModules, Platform } from 'react-native';

/** A native OS link opens a page; it never supplies an agent instruction or tool grant. */
export type MobileBrowserLinkRequest = { id: number; url: string };

export function mobileBrowserLinkURL(address: string | null): string | null {
  if (!address || address.length > 2048) return null;
  try {
    const url = new URL(address);
    if (!['http:', 'https:'].includes(url.protocol) || !url.hostname || url.username || url.password) return null;
    // Preserve existing Aglit universal-link routes, including chats and invitations.
    if (['console.aglit.ai', 'console.aglit.app'].includes(url.hostname)) return null;
    return url.href;
  } catch { return null; }
}

// Scene-based cold launches may deliver their URL before React subscribes.
let initialLaunchURL: Promise<string | null> | undefined;
export function getInitialMobileLaunchURL(): Promise<string | null> {
  return initialLaunchURL ??= Linking.getInitialURL().then(async address => {
    if (address || Platform.OS !== 'ios') return address;
    return await NativeModules.MobileVitreModule?.getInitialBrowserURL?.() ?? null;
  });
}

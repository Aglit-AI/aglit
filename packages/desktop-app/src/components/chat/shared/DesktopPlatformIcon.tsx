import React from 'react';

export type DesktopPlatform = 'apple' | 'windows' | 'other';

const APPLE_PATH =
  'M17.05 20.28c-.98.95-2.05.8-3.08.35-1.09-.47-2.09-.5-3.24 0-1.44.62-2.2.44-3.06-.36C2.79 18.25 3.74 12.85 5.3 10.4c1.11-1.75 2.83-2.78 4.45-2.78 1.66 0 2.7.91 4.08.91 1.34 0 2.17-.91 4.07-.91 1.43 0 2.95.78 4.06 2.13-3.57 1.96-2.99 7.08.62 8.45-.72 1.86-1.66 3.57-3.53 5.08M15.03 5.54C15.99 4.38 17.5 3.48 19 3.5c.2 2.04-.55 3.57-1.5 4.69-.93 1.09-2.48 1.93-3.96 1.81-.24-1.96.55-3.5 1.49-4.46';
const WINDOWS_PATH =
  'M2 3.4 10.6 2.2v8.9H2V3.4Zm9.6-1.35L22 0v11.1H11.6V2.05ZM2 12.1h8.6V21L2 19.8v-7.7Zm9.6 0H22V24l-10.4-2.05V12.1Z';

export const normalizeDesktopPlatform = (value: unknown): DesktopPlatform => {
  const normalized = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (/darwin|macos|mac os|apple/.test(normalized)) {
    return 'apple';
  }
  if (/win32|windows|win64/.test(normalized)) {
    return 'windows';
  }
  return 'other';
};

export const detectLocalDesktopPlatform = (): DesktopPlatform => {
  if (typeof navigator === 'undefined') {
    return 'other';
  }
  return normalizeDesktopPlatform(`${navigator.platform} ${navigator.userAgent}`);
};

export const DesktopPlatformIcon = ({
  platform,
  ...props
}: React.SVGProps<SVGSVGElement> & { platform: DesktopPlatform }) => {
  if (platform === 'other') {
    return null;
  }
  return (
    <svg
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden="true"
      data-platform-icon={platform}
      {...props}
    >
      <path d={platform === 'apple' ? APPLE_PATH : WINDOWS_PATH} />
    </svg>
  );
};

const toSvgDataUri = (path: string): string =>
  `data:image/svg+xml;utf8,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="#111827"><path d="${path}"/></svg>`
  )}`;

const PLATFORM_ICON_DATA_URIS: Partial<Record<DesktopPlatform, string>> = {
  apple: toSvgDataUri(APPLE_PATH),
  windows: toSvgDataUri(WINDOWS_PATH),
};

export const resolveDesktopPlatformIconDataUri = (value: unknown): string | null =>
  PLATFORM_ICON_DATA_URIS[normalizeDesktopPlatform(value)] ?? null;

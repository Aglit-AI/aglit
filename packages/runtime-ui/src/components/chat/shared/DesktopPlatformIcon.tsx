import React from 'react';

export type DesktopPlatform = 'apple' | 'windows' | 'other';

const APPLE_LEAF_PATH =
  'M16.4 2.2c.1 1.1-.3 2.1-1 2.9-.8.9-1.9 1.5-3 1.4-.1-1.1.3-2.1 1-2.9.8-.9 1.9-1.5 3-1.4z';
const APPLE_BODY_PATH =
  'M20.1 17.3c-.4.9-.7 1.3-1.2 2.1-.8 1.2-1.9 2.7-3.2 2.7-1.2 0-1.5-.8-3.1-.8s-2 .8-3.1.8c-1.4 0-2.4-1.3-3.2-2.5-2.2-3.3-2.4-7.2-1.1-9.3.9-1.5 2.4-2.4 3.8-2.4 1.5 0 2.4.8 3.6.8s1.9-.8 3.6-.8c1.3 0 2.7.7 3.6 2-3.2 1.8-2.7 6.3.4 7.4z';
const WINDOWS_PATH =
  'M3 5.1 10.7 4v7.3H3V5.1zm8.6-1.2L21 2.6v8.7h-9.4V3.9zM3 12.4h7.7v7.3L3 18.6v-6.2zm8.6 0H21v8.7l-9.4-1.3v-7.4z';

export const normalizeDesktopPlatform = (value: unknown): DesktopPlatform => {
  const normalized = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (/darwin|macos|mac os|^mac$|apple|iphone|ipad|ios/.test(normalized)) {
    return 'apple';
  }
  if (/win32|windows|win64|^win$/.test(normalized)) {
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
      {platform === 'apple' ? (
        <>
          <path d={APPLE_LEAF_PATH} />
          <path d={APPLE_BODY_PATH} />
        </>
      ) : (
        <path d={WINDOWS_PATH} />
      )}
    </svg>
  );
};

const toSvgDataUri = (inner: string): string =>
  `data:image/svg+xml;utf8,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="#111827">${inner}</svg>`
  )}`;

const PLATFORM_ICON_DATA_URIS: Partial<Record<DesktopPlatform, string>> = {
  apple: toSvgDataUri(`<path d="${APPLE_LEAF_PATH}"/><path d="${APPLE_BODY_PATH}"/>`),
  windows: toSvgDataUri(`<path d="${WINDOWS_PATH}"/>`),
};

export const resolveDesktopPlatformIconDataUri = (value: unknown): string | null =>
  PLATFORM_ICON_DATA_URIS[normalizeDesktopPlatform(value)] ?? null;

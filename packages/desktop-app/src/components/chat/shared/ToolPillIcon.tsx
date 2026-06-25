import React, { memo, useEffect, useState } from 'react';

interface ToolPillIconProps {
  src?: string | null;
  sizeClassName?: string;
  className?: string;
  fallback?: React.ReactNode;
  forceWhite?: boolean;
  showIconWell?: boolean;
}

const LOCALHOST_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]']);
const EMOJI_ICON_PATTERN = /\p{Extended_Pictographic}/u;
const REMOTE_DEVICE_PATH_PREFIX = '/devices';

export const sanitizeToolPillIconSrc = (src?: string | null): string | null => {
  if (typeof src !== 'string') {
    return null;
  }
  const trimmed = src.trim();
  if (!trimmed) {
    return null;
  }

  if (
    /^data:image\/(png|jpe?g|gif|webp|x-icon|vnd\.microsoft\.icon|svg\+xml);base64,[a-z0-9+/=\s]+$/i.test(
      trimmed
    )
  ) {
    return trimmed;
  }
  if (
    /^data:image\/svg\+xml;(?:charset=utf-8;)?utf8,[a-z0-9\-._~%!$&'()*+,;=:@/?[\]]+$/i.test(
      trimmed
    )
  ) {
    return trimmed;
  }

  if (/^(\/|\.\/|\.\.\/)/.test(trimmed)) {
    return trimmed;
  }

  try {
    const url = new URL(trimmed);
    if (url.protocol === 'https:') {
      return trimmed;
    }
    if (url.protocol === 'http:' && LOCALHOST_HOSTNAMES.has(url.hostname.toLowerCase())) {
      return trimmed;
    }
    return null;
  } catch {
    return null;
  }
};

export const resolveToolPillIconSrc = (src?: string | null): string | null => {
  const safeSrc = sanitizeToolPillIconSrc(src);
  if (!safeSrc) {
    return null;
  }
  if (safeSrc.startsWith('/icons/') && typeof window !== 'undefined') {
    const pathname = window.location?.pathname ?? '';
    if (pathname.startsWith(`${REMOTE_DEVICE_PATH_PREFIX}/`)) {
      return `${REMOTE_DEVICE_PATH_PREFIX}${safeSrc}`;
    }
    if (pathname === '/remote-access' || pathname.startsWith('/remote-access/')) {
      return `/remote-access${safeSrc}`;
    }
  }
  return safeSrc;
};

export const isEmojiToolPillIcon = (src?: string | null): boolean => {
  if (typeof src !== 'string') {
    return false;
  }
  const trimmed = src.trim();
  if (!trimmed || trimmed.length > 8) {
    return false;
  }
  if (sanitizeToolPillIconSrc(trimmed)) {
    return false;
  }
  return EMOJI_ICON_PATTERN.test(trimmed);
};

export const ToolPillIcon = memo(function ToolPillIcon({
  src,
  sizeClassName = 'h-3.5 w-3.5',
  className = '',
  fallback = null,
  forceWhite = false,
  showIconWell = false,
}: ToolPillIconProps) {
  const [didFail, setDidFail] = useState(false);
  const safeSrc = resolveToolPillIconSrc(src);
  const emojiIcon = isEmojiToolPillIcon(src) ? src!.trim() : null;

  useEffect(() => {
    setDidFail(false);
  }, [emojiIcon, safeSrc]);

  if (emojiIcon && !didFail) {
    return (
      <span
        aria-hidden="true"
        className={[
          sizeClassName,
          'inline-flex shrink-0 items-center justify-center leading-none',
          className,
        ]
          .filter(Boolean)
          .join(' ')}
      >
        {emojiIcon}
      </span>
    );
  }

  if (!safeSrc || didFail) {
    return fallback ? <>{fallback}</> : null;
  }

  const image = (
    <img
      src={safeSrc}
      alt=""
      loading="lazy"
      referrerPolicy="no-referrer"
      className={[
        sizeClassName,
        'shrink-0 object-contain',
        forceWhite ? '[filter:brightness(0)_invert(1)]' : '',
        className,
      ]
        .filter(Boolean)
        .join(' ')}
      onError={() => {
        setDidFail(true);
      }}
    />
  );

  if (!showIconWell || forceWhite) {
    return image;
  }

  return (
    <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md border border-slate-900/10 bg-slate-900/85 shadow-[inset_0_1px_0_rgba(255,255,255,0.16)]">
      {image}
    </span>
  );
});

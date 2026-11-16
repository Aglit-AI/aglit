import { APP_ORIGIN, DOMAIN_NAME } from '../config';
import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { CUSTOMER_STORE_LINKS } from '../hooks/useCustomerDownload';

const SAFE_FALLBACK_HOSTS = new Set([new URL(APP_ORIGIN).hostname, DOMAIN_NAME]);
const IOS_APP_STORE_URL = CUSTOMER_STORE_LINKS.ios;
const ANDROID_PLAY_STORE_URL = CUSTOMER_STORE_LINKS.android;

type ClientPlatform = 'ios' | 'android' | 'desktop';

const isSafeNativeTarget = (value: string | null): value is string =>
  typeof value === 'string' && value.startsWith('aglit-ai://');

const isSafeFallbackUrl = (value: string | null): value is string => {
  if (!value) {
    return false;
  }
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:') {
      return false;
    }
    return SAFE_FALLBACK_HOSTS.has(url.hostname) || url.hostname.endsWith(`.${DOMAIN_NAME}`);
  } catch {
    return false;
  }
};

const detectClientPlatform = (): ClientPlatform => {
  if (typeof navigator === 'undefined') {
    return 'desktop';
  }
  const platform = typeof navigator.platform === 'string' ? navigator.platform.toLowerCase() : '';
  const userAgent =
    typeof navigator.userAgent === 'string' ? navigator.userAgent.toLowerCase() : '';
  const touchPoints = typeof navigator.maxTouchPoints === 'number' ? navigator.maxTouchPoints : 0;
  if (/iphone|ipad|ipod/.test(userAgent) || (platform.includes('mac') && touchPoints > 1)) {
    return 'ios';
  }
  if (userAgent.includes('android')) {
    return 'android';
  }
  return 'desktop';
};

export function MobileOpenPage() {
  const [searchParams] = useSearchParams();
  const [showFallback, setShowFallback] = useState(false);
  const nativeTarget = searchParams.get('target');
  const fallbackUrl = searchParams.get('fallback');
  const safeNativeTarget = isSafeNativeTarget(nativeTarget) ? nativeTarget : null;
  const safeFallbackUrl = isSafeFallbackUrl(fallbackUrl)
    ? fallbackUrl
    : `${APP_ORIGIN}/`;
  const platform = useMemo(() => detectClientPlatform(), []);
  const isMobilePlatform = platform === 'ios' || platform === 'android';
  const installUrl = platform === 'android' ? ANDROID_PLAY_STORE_URL : IOS_APP_STORE_URL;

  const displayFallbackHost = useMemo(() => {
    try {
      return new URL(safeFallbackUrl).hostname;
    } catch {
      return new URL(APP_ORIGIN).hostname;
    }
  }, [safeFallbackUrl]);

  useEffect(() => {
    if (!isMobilePlatform) {
      window.location.replace(safeFallbackUrl);
      return;
    }

    if (!safeNativeTarget) {
      setShowFallback(true);
      return;
    }

    window.location.assign(safeNativeTarget);
    const timeout = window.setTimeout(() => {
      setShowFallback(true);
    }, 1200);
    return () => window.clearTimeout(timeout);
  }, [isMobilePlatform, safeFallbackUrl, safeNativeTarget]);

  if (!isMobilePlatform) {
    return null;
  }

  return (
    <main className="min-h-screen bg-slate-950 text-white">
      <div className="mx-auto flex min-h-screen w-full max-w-lg flex-col items-center justify-center px-6 py-12 text-center">
        <img src="/logo-icon.png" alt="Aglit AI" className="mb-8 h-14 w-14 drop-shadow-[0_0_1px_white]" />
        <h1 className="text-2xl font-semibold tracking-normal">Opening Aglit AI</h1>
        <p className="mt-3 text-sm leading-6 text-slate-300">
          If the mobile app does not open automatically, continue in the browser or install the app.
        </p>
        <div className="mt-8 flex w-full flex-col gap-3">
          {isMobilePlatform && safeNativeTarget ? (
            <a
              href={safeNativeTarget}
              className="rounded-xl bg-sky-400 px-5 py-3 text-sm font-semibold text-slate-950"
            >
              Open Mobile App
            </a>
          ) : null}
          {isMobilePlatform ? (
            <a
              href={installUrl}
              className="rounded-xl border border-slate-600 px-5 py-3 text-sm font-semibold text-white"
            >
              Install Aglit AI
            </a>
          ) : null}
          {showFallback ? (
            <a
              href={safeFallbackUrl}
              className="rounded-xl border border-slate-600 px-5 py-3 text-sm font-semibold text-white"
            >
              Continue on {displayFallbackHost}
            </a>
          ) : null}
          <Link to="/" className="px-5 py-2 text-sm font-medium text-slate-400">
            Back to Aglit
          </Link>
        </div>
      </div>
    </main>
  );
}

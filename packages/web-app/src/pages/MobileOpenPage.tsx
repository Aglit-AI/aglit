import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';

const SAFE_FALLBACK_HOSTS = new Set(['app.aglit.ai', 'aglit.ai']);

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
    return SAFE_FALLBACK_HOSTS.has(url.hostname) || url.hostname.endsWith('.aglit.ai');
  } catch {
    return false;
  }
};

export function MobileOpenPage() {
  const [searchParams] = useSearchParams();
  const [showFallback, setShowFallback] = useState(false);
  const nativeTarget = searchParams.get('target');
  const fallbackUrl = searchParams.get('fallback');
  const safeNativeTarget = isSafeNativeTarget(nativeTarget) ? nativeTarget : null;
  const safeFallbackUrl = isSafeFallbackUrl(fallbackUrl) ? fallbackUrl : 'https://app.aglit.ai/';

  const displayFallbackHost = useMemo(() => {
    try {
      return new URL(safeFallbackUrl).hostname;
    } catch {
      return 'app.aglit.ai';
    }
  }, [safeFallbackUrl]);

  useEffect(() => {
    if (!safeNativeTarget) {
      setShowFallback(true);
      return;
    }

    window.location.assign(safeNativeTarget);
    const timeout = window.setTimeout(() => {
      setShowFallback(true);
    }, 1200);
    return () => window.clearTimeout(timeout);
  }, [safeNativeTarget]);

  return (
    <main className="min-h-screen bg-slate-950 text-white">
      <div className="mx-auto flex min-h-screen w-full max-w-lg flex-col items-center justify-center px-6 py-12 text-center">
        <img
          src="/logo-icon-white.png"
          alt="Aglit AI"
          className="mb-8 h-14 w-14 rounded-2xl"
        />
        <h1 className="text-2xl font-semibold tracking-normal">Opening Aglit AI</h1>
        <p className="mt-3 text-sm leading-6 text-slate-300">
          If the mobile app does not open automatically, continue in the browser.
        </p>
        <div className="mt-8 flex w-full flex-col gap-3">
          {safeNativeTarget ? (
            <a
              href={safeNativeTarget}
              className="rounded-xl bg-sky-400 px-5 py-3 text-sm font-semibold text-slate-950"
            >
              Open Mobile App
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

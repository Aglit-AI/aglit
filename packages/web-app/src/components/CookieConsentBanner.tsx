import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';

import { useTypedTranslation } from '../i18n';
import {
  CONSENT_CHANGE_EVENT,
  CONSENT_STORAGE_KEY_NAME,
  type ConsentStatus,
  getConsentStatus,
  setConsentStatus,
} from '../utils/analytics';
import { isLocalWebAppHost } from '../config';

const isEmbeddedMobileRoute = (): boolean => {
  if (typeof window === 'undefined') {
    return false;
  }
  try {
    const searchParams = new URLSearchParams(window.location.search);
    if (
      searchParams.get('client') === 'mobile' ||
      searchParams.has('_mobileSurface') ||
      searchParams.get('mobile') === '1'
    ) {
      return true;
    }
    const classList = window.document?.documentElement?.classList;
    return Boolean(
      classList?.contains('mobile-embedded-mode') ||
        classList?.contains('aglit-mobile-webview-embed') ||
        (window as Window & { ReactNativeWebView?: unknown }).ReactNativeWebView
    );
  } catch {
    return false;
  }
};

/** The signed-in Console reports usage without asking (see runtime-ui analytics), so it shows no banner. */
export function CookieConsentBanner() {
  if (typeof window !== undefined && isLocalWebAppHost(window.location.hostname)) return null;
  return <WebsiteCookieConsentBanner />;
}

function WebsiteCookieConsentBanner() {
  const { t } = useTypedTranslation();
  const [status, setStatus] = useState<ConsentStatus>('pending');
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    if (isEmbeddedMobileRoute()) {
      setConsentStatus('denied');
      setStatus('denied');
      setVisible(false);
      return;
    }
    const currentStatus = getConsentStatus();
    setStatus(currentStatus);
    // Only show banner if consent is pending (not yet decided)
    if (currentStatus === 'pending') {
      setVisible(true);
    }
    // A choice made elsewhere (Your Privacy Choices, another tab) closes the banner.
    const sync = () => {
      const next = getConsentStatus();
      setStatus(next);
      if (next !== 'pending') {
        setVisible(false);
      }
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === null || event.key === CONSENT_STORAGE_KEY_NAME) sync();
    };
    window.addEventListener(CONSENT_CHANGE_EVENT, sync);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener(CONSENT_CHANGE_EVENT, sync);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  const handleAccept = () => {
    setConsentStatus('granted');
    setStatus('granted');
    setVisible(false);
  };

  const handleDecline = () => {
    setConsentStatus('denied');
    setStatus('denied');
    setVisible(false);
  };

  if (!visible || status !== 'pending') {
    return null;
  }

  return (
    <div className="aglit-cookie-consent-banner fixed inset-x-0 bottom-0 z-50 flex justify-center px-3 pb-3 pt-3 sm:px-4 sm:pb-4 sm:pt-6">
      <div aria-hidden="true" className="pointer-events-none fixed inset-0 -z-10 bg-black/20" />
      <div className="aglit-cookie-consent-card max-h-[75dvh] overflow-y-auto w-full max-w-3xl rounded-2xl border border-black/10 bg-white/95 p-3 text-black shadow-[0_28px_84px_-38px_rgba(0,0,0,0.52)] backdrop-blur sm:p-6">
        <div className="text-left">
          <h3 className="sr-only text-xl font-semibold text-black sm:not-sr-only">
            {t('webApp.cookieConsent.title')}
          </h3>
          <p className="line-clamp-2 text-sm text-black/62 sm:mt-3 sm:line-clamp-none sm:text-base">
            {t('webApp.cookieConsent.description')}
          </p>
          <Link
            to="/privacy"
            className="mt-1 inline-block text-sm font-medium text-black hover:underline sm:mt-2"
          >
            {t('webApp.cookieConsent.learnMore')}
          </Link>
        </div>
        <div className="mt-2 flex flex-wrap justify-end gap-3 sm:mt-4">
          <button
            onClick={handleDecline}
            className="aglit-cookie-consent-decline rounded-full border border-black/15 bg-white px-5 py-2 text-sm font-medium text-black transition-colors hover:border-black/35 hover:bg-neutral-50 sm:px-8 sm:py-2.5"
          >
            {t('webApp.cookieConsent.decline')}
          </button>
          <button
            onClick={handleAccept}
            className="aglit-cookie-consent-accept rounded-full border border-black bg-black px-5 py-2 text-sm font-medium text-white transition-colors hover:bg-neutral-800 sm:px-8 sm:py-2.5"
          >
            {t('webApp.cookieConsent.accept')}
          </button>
        </div>
      </div>
    </div>
  );
}

import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';

import { useTypedTranslation } from '../i18n';
import { type ConsentStatus, getConsentStatus, setConsentStatus } from '../utils/analytics';

export function CookieConsentBanner() {
  const { t } = useTypedTranslation();
  const [status, setStatus] = useState<ConsentStatus>('pending');
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const currentStatus = getConsentStatus();
    setStatus(currentStatus);
    // Only show banner if consent is pending (not yet decided)
    if (currentStatus === 'pending') {
      setVisible(true);
    }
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
    <div className="fixed inset-x-0 bottom-0 z-50 flex justify-center px-3 pb-3 pt-6 sm:px-4 sm:pb-4">
      <div className="w-full max-w-3xl rounded-2xl border border-blue-400/20 bg-slate-900/95 p-5 shadow-2xl backdrop-blur sm:p-6">
        <div className="text-left">
          <h3 className="text-lg font-semibold text-white sm:text-xl">
            {t('webApp.cookieConsent.title')}
          </h3>
          <p className="mt-3 text-sm text-blue-200/80 sm:text-base">
            {t('webApp.cookieConsent.description')}
          </p>
          <Link
            to="/privacy"
            className="mt-2 inline-block text-sm font-medium text-cyan-300 hover:text-cyan-200 hover:underline"
          >
            {t('webApp.cookieConsent.learnMore')}
          </Link>
        </div>
        <div className="mt-5 flex flex-col gap-3 sm:flex-row sm:justify-end">
          <button
            onClick={handleDecline}
            className="rounded-lg border border-blue-400/30 bg-transparent px-6 py-2.5 text-sm font-medium text-blue-200 transition-colors hover:border-blue-400/50 hover:bg-blue-900/30 sm:px-8"
          >
            {t('webApp.cookieConsent.decline')}
          </button>
          <button
            onClick={handleAccept}
            className="rounded-lg bg-cyan-500 px-6 py-2.5 text-sm font-medium text-white transition-colors hover:bg-cyan-400 sm:px-8"
          >
            {t('webApp.cookieConsent.accept')}
          </button>
        </div>
      </div>
    </div>
  );
}

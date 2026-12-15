import React, { useEffect } from 'react';

import { useTypedTranslation } from '../i18n';
import { trackEvent } from '../utils/analytics';

const SubscriptionCancelledPage: React.FC = () => {
  const { t } = useTypedTranslation();
  useEffect(() => {
    trackEvent('subscription_checkout_cancelled', {
      source: 'stripe_checkout',
    });
  }, []);

  const handleClose = () => {
    try {
      window.close();
    } catch {
      // Ignore close errors
    }
  };

  return (
    <div
      className="min-h-screen flex items-center justify-center m-0 p-0"
      style={{
        fontFamily: "'Sora', 'Manrope', -apple-system, BlinkMacSystemFont, sans-serif",
        background: 'linear-gradient(180deg, #0b172a 0%, #101f38 55%, #0a1629 100%)',
        color: '#fafafa',
      }}
    >
      <div
        className="text-center max-w-sm w-11/12 p-12 rounded-3xl"
        style={{
          background: 'rgba(37, 99, 235, 0.12)',
          backdropFilter: 'blur(24px)',
          boxShadow: '0 12px 48px -24px rgba(15, 23, 42, 0.85)',
          border: '1px solid rgba(56, 189, 248, 0.25)',
        }}
      >
        <h1 className="text-3xl font-bold mb-4">{t('webApp.subscriptionCancelled')}</h1>
        <p className="text-lg mb-6 opacity-90">{t('webApp.noWorries')}</p>
        <p className="text-lg opacity-90">{t('webApp.closeWindowReturn')}</p>
        <button
          type="button"
          onClick={handleClose}
          className="mt-8 inline-flex min-h-[44px] items-center justify-center rounded-full px-6 text-base font-semibold text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-300 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-900"
          style={{ background: '#2563eb' }}
        >
          {t('common.action.close')}
        </button>
      </div>
    </div>
  );
};

export default SubscriptionCancelledPage;

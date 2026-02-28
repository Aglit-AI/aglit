import React, { useEffect } from 'react';

import { useTypedTranslation } from '../i18n';
import { trackEvent } from '../utils/analytics';

const SubscriptionCancelledPage: React.FC = () => {
  const { t } = useTypedTranslation();
  useEffect(() => {
    trackEvent('subscription_checkout_cancelled', {
      source: 'stripe_checkout',
    });

    // Auto-close window after 3 seconds
    const interval = setInterval(() => {
      try {
        window.close();
      } catch {
        // Ignore close errors
      }
    }, 3000);

    // Cleanup interval on unmount
    return () => clearInterval(interval);
  }, []);

  const handleClose = () => {
    try {
      window.close();
    } catch {
      // Ignore close errors
    }
  };

  // Handle click anywhere to close
  const handleClick = () => {
    handleClose();
  };

  return (
    <div
      className="min-h-screen flex items-center justify-center m-0 p-0 cursor-pointer"
      style={{
        fontFamily: "'Sora', 'Manrope', -apple-system, BlinkMacSystemFont, sans-serif",
        background: 'linear-gradient(180deg, #0b172a 0%, #101f38 55%, #0a1629 100%)',
        color: '#fafafa',
      }}
      onClick={handleClick}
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
      </div>
    </div>
  );
};

export default SubscriptionCancelledPage;

import React, { useEffect } from 'react';
import { useSearchParams } from 'react-router-dom';

import { useTypedTranslation } from '../i18n';
import { trackEvent } from '../utils/analytics';

// Extend window interface for electronAPI
declare global {
  interface Window {
    electronAPI?: {
      invoke: (channel: string, ...args: unknown[]) => Promise<unknown>;
    };
  }
}

const SubscriptionSuccessPage: React.FC = () => {
  const { t } = useTypedTranslation();
  const [searchParams] = useSearchParams();
  const plan = searchParams.get('plan') || 'Premium';
  const isUpgrade = searchParams.get('upgrade') === 'true';
  const isSeatTopUp = searchParams.get('seatTopUp') === 'true';

  useEffect(() => {
    trackEvent('subscription_checkout_success', {
      // Only report known plan categories. Keep checkout identifiers and free text out of GA.
      plan: /^(pro|premium|team|enterprise)$/i.test(plan) ? plan.toLowerCase() : 'other',
      is_upgrade: isUpgrade ? 1 : 0,
      is_seat_top_up: isSeatTopUp ? 1 : 0,
    });

    // Try to bring the desktop app into focus
    if (window.electronAPI || navigator.userAgent.includes('Electron')) {
      // We're in Electron context, try to focus main window
      setTimeout(() => {
        try {
          if (window.electronAPI && window.electronAPI.invoke) {
            window.electronAPI.invoke('app:focus');
          }
        } catch {
          // Ignore focus errors
        }
      }, 1000);
    }
  }, [isSeatTopUp, isUpgrade, plan]);

  const handleClose = () => {
    try {
      window.close();
    } catch {
      // Ignore close errors
    }
  };

  // Handle ESC key to close
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        handleClose();
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, []);

  return (
    <div
      className="min-h-screen flex flex-col items-center justify-center m-0 p-0"
      style={{
        fontFamily:
          "'Sora', 'Manrope', -apple-system, BlinkMacSystemFont, 'Segoe UI', 'Roboto', 'Oxygen', 'Ubuntu', 'Cantarell', sans-serif",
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
          animation: 'fadeInUp 0.6s ease-out',
        }}
      >
        {/* Success Icon */}
        <div
          className="w-20 h-20 mx-auto mb-6 rounded-full flex items-center justify-center"
          style={{
            background: 'linear-gradient(135deg, #2563eb 0%, #38bdf8 100%)',
            boxShadow: '0 8px 32px rgba(37, 99, 235, 0.4)',
            animation: 'scaleIn 0.5s ease-out',
          }}
        >
          <svg
            className="w-10 h-10 text-white"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="3"
            style={{
              animation: 'drawIcon 0.8s ease-in-out 0.3s both',
            }}
          >
            <path
              d="M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2z"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </div>

        {/* Title */}
        <h1
          className="text-3xl font-bold mb-4"
          style={{
            animation: 'fadeInUp 0.6s ease-out 0.5s both',
            opacity: 0,
          }}
        >
          {t('webApp.subscriptionActivated')}
        </h1>

        {/* Message */}
        <p
          className="text-lg mb-6"
          style={{
            opacity: 0.9,
            animation: 'fadeInUp 0.6s ease-out 0.7s both',
          }}
        >
          {t('webApp.subscriptionMessage', { plan })}
        </p>

        {/* Close Message */}
        <p
          className="text-sm mb-8"
          style={{
            opacity: 0.8,
            animation: 'fadeInUp 0.6s ease-out 0.9s both',
          }}
        >
          {t('webApp.closeWindowReturn')}
        </p>
      </div>

      <style>{`
        @keyframes scaleIn {
          from { transform: scale(0); }
          to { transform: scale(1); }
        }

        @keyframes drawIcon {
          0% { stroke-dasharray: 0, 100; }
          100% { stroke-dasharray: 100, 0; }
        }

        @keyframes fadeInUp {
          from {
            opacity: 0;
            transform: translateY(20px);
          }
          to {
            opacity: 1;
            transform: translateY(0);
          }
        }
        @media (prefers-reduced-motion: reduce) {
          [style*="fadeInUp"],
          [style*="scaleIn"],
          [style*="drawIcon"] {
            animation: none !important;
          }
        }
      `}</style>
      <button
        type="button"
        onClick={handleClose}
        className="mt-6 inline-flex min-h-[44px] items-center justify-center rounded-full px-6 text-base font-semibold text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-300 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-900"
        style={{ background: '#2563eb' }}
      >
        {t('common.action.close')}
      </button>
    </div>
  );
};

export default SubscriptionSuccessPage;

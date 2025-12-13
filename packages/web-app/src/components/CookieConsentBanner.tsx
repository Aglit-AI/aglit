import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { getConsentStatus, setConsentStatus, type ConsentStatus } from '../utils/analytics';

export function CookieConsentBanner() {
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
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm">
      <div className="mx-4 w-full max-w-lg rounded-2xl border border-blue-400/20 bg-slate-900 p-6 shadow-2xl sm:mx-0 sm:p-8">
        <div className="text-center">
          <h3 className="text-xl font-semibold text-white sm:text-2xl">
            Cookie Consent
          </h3>
          <p className="mt-4 text-sm text-blue-200/80 sm:text-base">
            We use Google Analytics and Cloudflare Web Analytics to understand how visitors
            interact with our website, helping us improve your experience. No personal data
            is shared with third parties for advertising purposes.
          </p>
          <Link
            to="/privacy"
            className="mt-2 inline-block text-sm font-medium text-cyan-300 hover:text-cyan-200 hover:underline"
          >
            Learn more in our Privacy Policy
          </Link>
        </div>
        <div className="mt-6 flex flex-col gap-3 sm:flex-row sm:justify-center">
          <button
            onClick={handleDecline}
            className="rounded-lg border border-blue-400/30 bg-transparent px-6 py-2.5 text-sm font-medium text-blue-200 transition-colors hover:border-blue-400/50 hover:bg-blue-900/30 sm:px-8"
          >
            Decline
          </button>
          <button
            onClick={handleAccept}
            className="rounded-lg bg-cyan-500 px-6 py-2.5 text-sm font-medium text-white transition-colors hover:bg-cyan-400 sm:px-8"
          >
            Accept
          </button>
        </div>
      </div>
    </div>
  );
}

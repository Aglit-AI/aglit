import {
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
  memo,
  useCallback,
  useEffect,
  useId,
  useState,
} from 'react';

import { AlertTriangle, X } from 'lucide-react';

import { OneTimeCodeField } from './OneTimeCodeField';

export type EmailLoginDialogRequestCodeResult =
  | {
      ok: true;
    }
  | {
      ok: false;
      message: string;
      ineligible?: false;
    }
  | {
      ok: false;
      ineligible: true;
    };

export type EmailLoginDialogVerifyCodeResult<TPayload = unknown> =
  | {
      ok: true;
      payload?: TPayload;
    }
  | {
      ok: false;
      message: string;
    };

export interface CompanyEmailLoginDialogProps<TPayload = unknown> {
  isOpen: boolean;
  title?: string;
  emailPromptText: string;
  emailPlaceholder: string;
  onRequestCode: (email: string) => Promise<EmailLoginDialogRequestCodeResult>;
  onVerifyCode: (
    email: string,
    code: string
  ) => Promise<EmailLoginDialogVerifyCodeResult<TPayload>>;
  onSuccess?: (payload?: TPayload) => void;
  onDialogShown?: () => void;
  onClose?: () => void;
  showHeader?: boolean;
  showCloseButton?: boolean;
  requestCodeLabel?: string;
  verifyLabel?: string;
  sendingCodeLabel?: string;
  verifyingLabel?: string;
  resendCodeLabel?: string;
  emailLabel?: string;
  verifyCodeLabel?: string;
  verificationCodePlaceholder?: string;
  verificationCodeMaxLength?: number;
  contextPanel?: ReactNode;
  className?: string;
  contentClassName?: string;
  headerClassName?: string;
  companyLogoSrc?: string | null;
  companyName?: string;
}

export const CompanyEmailLoginDialog = memo(function CompanyEmailLoginDialog<TPayload = unknown>({
  isOpen,
  title = 'Email Verification',
  emailPromptText,
  emailPlaceholder,
  onRequestCode,
  onVerifyCode,
  onSuccess,
  onDialogShown,
  onClose,
  showHeader = true,
  showCloseButton = false,
  requestCodeLabel = 'Send Code',
  verifyLabel = 'Verify & Access',
  sendingCodeLabel = 'Sending...',
  verifyingLabel = 'Verifying...',
  resendCodeLabel = 'Resend Code',
  emailLabel = 'Email',
  verifyCodeLabel = 'Verification Code',
  verificationCodePlaceholder = '123456',
  verificationCodeMaxLength = 6,
  contextPanel,
  className = '',
  contentClassName = 'px-4 pt-4 sm:px-6 sm:pt-5',
  headerClassName = '',
  companyLogoSrc = null,
  companyName,
}: CompanyEmailLoginDialogProps<TPayload>) {
  const [validating, setValidating] = useState(false);
  const [requestingCode, setRequestingCode] = useState(false);
  const [codeSent, setCodeSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [email, setEmail] = useState('');
  const [verificationCode, setVerificationCode] = useState('');
  const verificationCodeInputId = useId();

  useEffect(() => {
    if (isOpen) {
      onDialogShown?.();
      return;
    }
    setCodeSent(false);
    setVerificationCode('');
    setEmail('');
    setError(null);
  }, [isOpen, onDialogShown]);

  const requestCode = useCallback(
    async (rawEmail: string): Promise<EmailLoginDialogRequestCodeResult> => {
      const normalizedEmail = rawEmail.trim().toLowerCase();
      if (!normalizedEmail) {
        return { ok: false, message: 'Email is required.' };
      }

      setRequestingCode(true);
      setError(null);
      try {
        const result = await onRequestCode(normalizedEmail);
        if (!result.ok) {
          return result;
        }
        setCodeSent(true);
        return { ok: true };
      } catch (error) {
        return {
          ok: false,
          message:
            error instanceof Error ? error.message : 'Unable to send code. Please try again.',
        };
      } finally {
        setRequestingCode(false);
      }
    },
    [onRequestCode]
  );

  const verifyCode = useCallback(
    async (
      rawEmail: string,
      rawCode: string
    ): Promise<EmailLoginDialogVerifyCodeResult<TPayload>> => {
      const normalizedEmail = rawEmail.trim().toLowerCase();
      const code = rawCode.trim();
      if (!normalizedEmail || !code) {
        return {
          ok: false,
          message: 'Email and code are required.',
        };
      }

      setValidating(true);
      setError(null);
      try {
        const result = await onVerifyCode(normalizedEmail, code);
        if (!result.ok) {
          return result;
        }

        onSuccess?.(result.payload);
        setVerificationCode('');
        return result;
      } catch (error) {
        return {
          ok: false,
          message:
            error instanceof Error ? error.message : 'Unable to verify code. Please try again.',
        };
      } finally {
        setValidating(false);
      }
    },
    [onSuccess, onVerifyCode]
  );

  const handleSubmit = useCallback(
    async (e: FormEvent) => {
      e.preventDefault();

      if (!codeSent) {
        const result = await requestCode(email);
        if (!result.ok && result.ineligible) {
          return;
        }
        if (!result.ok) {
          setError(result.message ?? 'Unable to send verification code.');
        }
        return;
      }

      const result = await verifyCode(email, verificationCode);
      if (!result.ok) {
        setError(result.message || 'Invalid or expired verification code.');
      }
    },
    [codeSent, email, requestCode, verificationCode, verifyCode]
  );

  const handleEmailKeyDown = useCallback(
    (e: KeyboardEvent<HTMLInputElement>) => {
      if (e.key !== 'Enter' || codeSent) {
        return;
      }
      e.preventDefault();
      void handleSubmit(e as unknown as FormEvent);
    },
    [codeSent, handleSubmit]
  );

  if (!isOpen) {
    return null;
  }

  const contextPanelNode = contextPanel ? (
    <div className="space-y-3 border-t border-slate-700/70 pt-3">{contextPanel}</div>
  ) : null;

  return (
    <div
      className={`w-full overflow-hidden rounded-[28px] border border-slate-700/80 bg-slate-900 shadow-[0_28px_84px_-38px_rgba(0,0,0,0.82)] ${className}`.trim()}
    >
      {showHeader ? (
        <div
          className={`flex flex-shrink-0 items-center justify-between border-b border-slate-800/80 px-4 py-4 sm:px-6 sm:py-5 ${headerClassName}`.trim()}
        >
          <div className="flex items-center gap-3">
            {companyLogoSrc ? (
              <span className="inline-flex h-10 w-10 flex-none items-center justify-center overflow-hidden rounded-xl border border-slate-700/70 shadow-[0_8px_24px_rgba(15,23,42,0.35)]">
                <img
                  src={companyLogoSrc}
                  alt={companyName || 'Company logo'}
                  className="h-full w-full object-cover"
                />
              </span>
            ) : null}
            <div className="flex flex-col gap-1">
              <h2 className="text-sm font-semibold leading-tight text-slate-50 sm:text-lg">
                {title}
              </h2>
            </div>
          </div>
          {showCloseButton ? (
            <button
              type="button"
              onClick={onClose}
              className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-slate-700/80 bg-slate-900/85 text-slate-300 transition hover:border-slate-500 hover:text-white"
              aria-label="Close"
            >
              <X className="h-4 w-4" />
            </button>
          ) : null}
        </div>
      ) : null}

      <form onSubmit={handleSubmit} className={`space-y-4 ${contentClassName}`.trim()}>
        <p className="text-sm leading-relaxed text-blue-100/80">{emailPromptText}</p>

        {error ? (
          <div className="bg-red-900/30 border border-red-700/50 rounded-lg p-3">
            <div className="flex items-center gap-2 text-red-300">
              <AlertTriangle size={16} />
              <span className="text-sm font-medium">{error}</span>
            </div>
          </div>
        ) : null}

        <div className="space-y-3">
          <div className="space-y-2">
            <label className="block text-sm font-medium text-blue-200">{emailLabel}</label>
            <div className="flex flex-col gap-2 sm:flex-row">
              <input
                type="email"
                placeholder={emailPlaceholder}
                value={email}
                onChange={event => setEmail(event.target.value)}
                onKeyDown={handleEmailKeyDown}
                className="min-w-0 flex-1 px-3 py-2 bg-slate-950/80 border border-slate-600/60 rounded-lg text-slate-100 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500/50 focus:border-blue-500/50 text-sm"
                autoFocus
                disabled={validating || requestingCode}
              />
              <button
                type={codeSent ? 'button' : 'submit'}
                onClick={codeSent ? () => void requestCode(email) : undefined}
                disabled={!email.trim() || validating || requestingCode}
                className="inline-flex h-10 items-center justify-center rounded-lg border border-blue-500/40 bg-blue-500/15 px-4 text-sm font-semibold text-white transition hover:bg-blue-500/25 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {requestingCode ? sendingCodeLabel : codeSent ? resendCodeLabel : requestCodeLabel}
              </button>
            </div>
          </div>
          {codeSent ? (
            <OneTimeCodeField
              inputId={verificationCodeInputId}
              label={verifyCodeLabel}
              value={verificationCode}
              onChange={setVerificationCode}
              resendLabel={resendCodeLabel}
              resendPendingLabel={sendingCodeLabel}
              onResend={() => void requestCode(email)}
              resendDisabled={!email.trim() || validating || requestingCode}
              resending={requestingCode}
              disabled={validating}
              placeholder={verificationCodePlaceholder}
              maxLength={verificationCodeMaxLength}
              labelClassName="text-blue-200"
              resendClassName="text-slate-200 hover:text-white"
              inputClassName="border-slate-600/60 bg-slate-950/80 text-slate-100 focus:border-blue-500/50 focus:ring-blue-500/50"
            />
          ) : null}
        </div>

        {codeSent ? (
          <div className="flex justify-end border-t border-slate-700/70 pt-4">
            <button
              type="submit"
              disabled={!email.trim() || validating || !verificationCode.trim()}
              className="group relative inline-flex items-center justify-center gap-2 rounded-lg bg-gradient-to-r from-blue-600 via-blue-500 to-sky-500 px-6 py-3 font-bold text-white shadow-[0_0_40px_rgba(59,130,246,0.4)] hover:shadow-[0_0_60px_rgba(59,130,246,0.8)] hover:scale-105 transition-all duration-300 border border-cyan-400/40 disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:scale-100"
            >
              <span>{validating ? verifyingLabel : verifyLabel}</span>
            </button>
          </div>
        ) : null}

        {contextPanelNode}
      </form>
    </div>
  );
});

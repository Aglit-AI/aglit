import {
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
  memo,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';

import { AlertTriangle, X } from 'lucide-react';

import { OneTimeCodeField } from './OneTimeCodeField';

export type EmailLoginDialogRequestCodeResult =
  | {
      ok: true;
      redirected?: boolean;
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
  onGoogleSignIn?: (loginHint?: string) => void | Promise<void>;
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
  onGoogleSignIn,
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
  const onDialogShownRef = useRef(onDialogShown);
  const wasOpenRef = useRef(false);
  const attemptRef = useRef(0);

  useEffect(() => () => { attemptRef.current += 1; }, []);

  useEffect(() => {
    onDialogShownRef.current = onDialogShown;
  }, [onDialogShown]);

  useEffect(() => {
    if (isOpen) {
      if (!wasOpenRef.current) {
        onDialogShownRef.current?.();
      }
      wasOpenRef.current = true;
      return;
    }
    if (!wasOpenRef.current) {
      return;
    }
    wasOpenRef.current = false;
    attemptRef.current += 1;
    setRequestingCode(false);
    setValidating(false);
    setCodeSent(false);
    setVerificationCode('');
    setEmail('');
    setError(null);
  }, [isOpen]);

  const requestCode = useCallback(
    async (rawEmail: string): Promise<EmailLoginDialogRequestCodeResult> => {
      const normalizedEmail = rawEmail.trim().toLowerCase();
      if (!normalizedEmail) {
        return { ok: false, message: 'Email is required.' };
      }

      setRequestingCode(true);
      setError(null);
      const attempt = ++attemptRef.current;
      try {
        // Route only a submitted complete address, never an input change.
        if (onGoogleSignIn && /^[a-z0-9](?:[a-z0-9._%+-]*[a-z0-9])?@gmail\.com$/i.test(normalizedEmail) &&
            !normalizedEmail.split('@')[0].includes('..')) {
          setCodeSent(false);
          setVerificationCode('');
          await onGoogleSignIn(normalizedEmail);
          return { ok: true, redirected: true };
        }
        const result = await onRequestCode(normalizedEmail);
        if (attempt !== attemptRef.current) return { ok: true, redirected: true };
        if (!result.ok) {
          return result;
        }
        setCodeSent(true);
        return { ok: true };
      } catch (error) {
        if (attempt !== attemptRef.current) return { ok: true, redirected: true };
        return {
          ok: false,
          message:
            error instanceof Error ? error.message : 'Unable to send code. Please try again.',
        };
      } finally {
        if (attempt === attemptRef.current) setRequestingCode(false);
      }
    },
    [onGoogleSignIn, onRequestCode]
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
      const attempt = ++attemptRef.current;
      try {
        const result = await onVerifyCode(normalizedEmail, code);
        if (attempt !== attemptRef.current) return { ok: true };
        if (!result.ok) {
          return result;
        }

        onSuccess?.(result.payload);
        setVerificationCode('');
        return result;
      } catch (error) {
        if (attempt !== attemptRef.current) return { ok: true };
        return {
          ok: false,
          message:
            error instanceof Error ? error.message : 'Unable to verify code. Please try again.',
        };
      } finally {
        if (attempt === attemptRef.current) setValidating(false);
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

  const startGoogleSignIn = useCallback(async () => {
    if (!onGoogleSignIn || validating || requestingCode) return;
    const attempt = ++attemptRef.current;
    setCodeSent(false);
    setVerificationCode('');
    setError(null);
    setRequestingCode(true);
    try {
      await onGoogleSignIn();
    } catch {
      if (attempt === attemptRef.current) setError('Unable to start Google sign-in. Please try again.');
    } finally {
      if (attempt === attemptRef.current) setRequestingCode(false);
    }
  }, [onGoogleSignIn, requestingCode, validating]);

  if (!isOpen) {
    return null;
  }

  const contextPanelNode = contextPanel ? (
    <div className="space-y-3 border-t border-black/10 pt-3">{contextPanel}</div>
  ) : null;

  return (
    <div
      className={`w-full overflow-hidden rounded-[28px] border border-black/10 bg-white text-black shadow-[0_28px_84px_-38px_rgba(0,0,0,0.52)] ${className}`.trim()}
    >
      {showHeader ? (
        <div
          className={`flex flex-shrink-0 items-center justify-between border-b border-black/10 px-4 py-4 sm:px-6 sm:py-5 ${headerClassName}`.trim()}
        >
          <div className="flex items-center gap-3">
            {companyLogoSrc ? (
              <span className="inline-flex h-10 w-10 flex-none items-center justify-center overflow-hidden rounded-xl bg-transparent">
                <img
                  src={companyLogoSrc}
                  alt={companyName || 'Company logo'}
                  className="h-full w-full object-contain"
                />
              </span>
            ) : null}
            <div className="flex flex-col gap-1">
              <h2 className="text-sm font-semibold leading-tight text-black sm:text-lg">{title}</h2>
            </div>
          </div>
          {showCloseButton ? (
            <button
              type="button"
              onClick={onClose}
              className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-black/10 bg-white text-black/60 transition hover:border-black/25 hover:text-black"
              aria-label="Close"
            >
              <X className="h-4 w-4" />
            </button>
          ) : null}
        </div>
      ) : null}

      <form onSubmit={handleSubmit} className={`space-y-4 ${contentClassName}`.trim()}>
        <p className="text-sm leading-relaxed text-black/65">{emailPromptText}</p>

        {error ? (
          <div className="rounded-lg border border-red-200 bg-red-50 p-3">
            <div className="flex items-center gap-2 text-red-700">
              <AlertTriangle size={16} />
              <span className="text-sm font-medium">{error}</span>
            </div>
          </div>
        ) : null}

        <div className="space-y-3">
          <div className="space-y-2">
            <label className="block text-sm font-medium text-black/70">{emailLabel}</label>
            <div className="flex flex-col gap-2 sm:flex-row">
              <input
                type="email"
                placeholder={emailPlaceholder}
                value={email}
                onChange={event => setEmail(event.target.value)}
                onKeyDown={handleEmailKeyDown}
                className="min-w-0 flex-1 rounded-lg border border-black/15 bg-white px-3 py-2 text-sm text-black placeholder-black/35 focus:border-black/35 focus:outline-none focus:ring-2 focus:ring-black/10"
                autoFocus
                disabled={validating || requestingCode}
              />
              <button
                type={codeSent ? 'button' : 'submit'}
                onClick={codeSent ? () => void requestCode(email) : undefined}
                disabled={!email.trim() || validating || requestingCode}
                className="inline-flex h-10 items-center justify-center rounded-lg border border-black/15 bg-black px-4 text-sm font-semibold text-white transition hover:bg-black/85 disabled:cursor-not-allowed disabled:opacity-50"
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
              labelClassName="text-black/70"
              resendClassName="text-black/65 hover:text-black"
              inputClassName="border-black/15 bg-white text-black focus:border-black/35 focus:ring-black/10"
            />
          ) : null}
        </div>

        {codeSent ? (
          <div className="flex justify-end border-t border-black/10 pt-4">
            <button
              type="submit"
              disabled={!email.trim() || validating || !verificationCode.trim()}
              className="group relative inline-flex items-center justify-center gap-2 rounded-lg border border-black bg-black px-6 py-3 font-bold text-white transition hover:bg-black/85 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <span>{validating ? verifyingLabel : verifyLabel}</span>
            </button>
          </div>
        ) : null}

        {onGoogleSignIn ? (
          <button
            type="button"
            onClick={() => void startGoogleSignIn()}
            disabled={validating || requestingCode}
            className="inline-flex w-full items-center justify-center rounded-lg border border-black/15 bg-white px-4 py-2.5 text-sm font-medium text-black transition hover:bg-neutral-50 disabled:opacity-50"
          >
            Continue with Google
          </button>
        ) : null}
        {contextPanelNode}
      </form>
    </div>
  );
});

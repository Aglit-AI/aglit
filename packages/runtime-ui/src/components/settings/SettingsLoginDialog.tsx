import { useTypedTranslation } from '@/i18n';

import { Fragment, memo, useEffect, useState } from 'react';

import { AuthenticationDialogHeader, CompanyEmailLoginDialog } from '@aglit-ai/shared-ui';
import { Dialog } from '../Dialog';
import {useLoginProviders} from '../../../../host-setup-shared/src/account-server/useLoginProviders';
import {getPublicAppOrigin} from '../../config/service-endpoints';
import {AccountServerSettings} from './AccountServerSettings';
import {CompanyEmailLoginDialog as BrowserEmailLoginDialog} from '../CompanyEmailLoginDialog';
import {isElectronDesktopContext} from '../../config/app-execution-context';
import {browserAccountServerController} from '../../config/browserAccountServer';
import {useAuth} from '../../hooks/useAuth';

interface SettingsLoginDialogProps {
  isOpen: boolean;
  zIndex?: number;
  onClose?: () => void;
  enabledProviders?: readonly ('google' | 'apple' | 'facebook' | 'x' | 'microsoft')[];
  isSigningIn: boolean;
  onGoogleSignIn: () => void | Promise<void>;
  onXSignIn: () => void | Promise<void>;
  onFacebookSignIn: () => void | Promise<void>;
  onAppleSignIn: () => void | Promise<void>;
  onMicrosoftSignIn: () => void | Promise<void>;
  onEmailSignIn?: () => void | Promise<void>;
}

export const SettingsLoginDialog = memo(function SettingsLoginDialog({
  isOpen,
  zIndex,
  onClose,
  enabledProviders,
  isSigningIn,
  onGoogleSignIn,
  onXSignIn,
  onFacebookSignIn,
  onAppleSignIn,
  onMicrosoftSignIn,
  onEmailSignIn,
}: SettingsLoginDialogProps) {
  const { t } = useTypedTranslation();
  const origin = getPublicAppOrigin();
  const options = useLoginProviders(origin, isOpen);
  const {checkAuth} = useAuth();
  const browserScope = window as Window & {__AGLIT_MOBILE_CLIENT__?: unknown; __AGLIT_BROWSER_NATIVE_SCOPE__?: unknown};
  const browserEmail = !isElectronDesktopContext() && !browserScope.__AGLIT_MOBILE_CLIENT__ && !browserScope.__AGLIT_BROWSER_NATIVE_SCOPE__;
  const enabled = (provider: 'google' | 'apple' | 'facebook' | 'x' | 'microsoft') =>
    !enabledProviders || enabledProviders.includes(provider);
  const showMicrosoftSignIn = true;
  const [signInError, setSignInError] = useState<string | null>(null);
  const [emailAvailable, setEmailAvailable] = useState(false);
  const [emailOpen, setEmailOpen] = useState(false);
  useEffect(() => {
    if (!isOpen || !onEmailSignIn) return;
    let active = true;
    void window.electronAPI?.devEmailSignIn?.(null).then(result => {
      if (active) setEmailAvailable(result.available);
    }).catch(() => {});
    return () => { active = false; };
  }, [isOpen, onEmailSignIn]);

  if (isOpen && emailOpen && browserEmail) {
    return <Dialog isOpen zIndex={zIndex} variant="chromeless" maxWidth="sm"
      onClose={() => setEmailOpen(false)}>
      <BrowserEmailLoginDialog isOpen userGlobal onSuccess={() => {
        setEmailOpen(false);
        void checkAuth();
      }} />
    </Dialog>;
  }
  if (isOpen && emailOpen && window.electronAPI?.devEmailSignIn) {
    const signIn = window.electronAPI.devEmailSignIn;
    return (
      <Dialog isOpen zIndex={zIndex} variant="chromeless" maxWidth="sm"
        showCloseButton={false} onClose={() => setEmailOpen(false)}>
        <CompanyEmailLoginDialog
          isOpen
          title="Email"
          emailPromptText="Enter your email to receive a one-time verification code."
          emailPlaceholder="name@example.com"
          showCloseButton
          onRequestCode={async email => {
            const result = await signIn({ email });
            return result.ok ? {ok:true} : {ok:false,message:result.message || 'Unable to send code.'};
          }}
          onVerifyCode={async (email, code) => {
            const result = await signIn({ email, code });
            return result.ok ? {ok:true} : {ok:false,message:result.message || 'Invalid or expired verification code.'};
          }}
          onClose={() => setEmailOpen(false)}
          onSuccess={() => {
            setEmailOpen(false);
            void onEmailSignIn?.();
          }}
        />
      </Dialog>
    );
  }
  const startSignIn = async (action: () => void | Promise<void>) => {
    setSignInError(null);
    try { await action(); }
    catch { setSignInError('Unable to open sign-in. Please try again.'); }
  };

  return (
    <Dialog
      isOpen={isOpen}
      zIndex={zIndex}
      onClose={onClose ?? (() => {})}
      variant="chromeless"
      maxWidth="sm"
      showCloseButton={false}
      headerContent={null}
      contentScrollable={false}
      contentClassName="p-0 overflow-visible"
    >
      <div className="aglit-auth-surface relative rounded-2xl bg-white">
        <AuthenticationDialogHeader title="Sign in or sign up" description="Continue with one of your accounts." onClose={onClose} />
        <div className="space-y-3 px-8 pb-8">
        {signInError ? <p role="alert" className="text-sm text-red-700">{signInError}</p> : null}
        {options.loading ? <p role="status" className="text-sm text-neutral-500">Loading sign-in options…</p> : null}
        {options.error ? <p role="alert" className="text-sm text-red-700">{options.error} <button type="button" onClick={options.reload}>Retry</button></p> : null}
        {options.providers.map(provider => <Fragment key={provider.id}>
        {provider.protocol === 'oidc' ? <AccountServerSettings loginOnly serverOrigin={origin} providerId={provider.id}/> : null}
        {provider.id === 'email' && provider.protocol === 'native' && options.discovery?.capabilities?.email?.enabled && (browserEmail || emailAvailable && onEmailSignIn) ? (
          <button type="button" onClick={() => void startSignIn(async () => {
            if (browserEmail) await browserAccountServerController().run({action:'set_account_server',server_url:origin});
            setEmailOpen(true);
          })}
            className="w-full rounded-lg border border-neutral-200 bg-white px-4 py-2.5 text-sm font-semibold text-neutral-950 transition hover:bg-neutral-50">
            Email
          </button>
        ) : null}
        {provider.protocol === 'native' && provider.id === 'google' && enabled('google') ? (
        <button
          type="button"
          onClick={() => {
            void startSignIn(onGoogleSignIn);
          }}
          disabled={isSigningIn}
          className="flex w-full items-center justify-center gap-2 rounded-lg border border-neutral-200 bg-white px-4 py-2.5 text-sm font-semibold text-neutral-950 transition hover:bg-neutral-50 disabled:opacity-60"
          title={t('auth.providerButtons.signInWithGoogle')}
        >
          {isSigningIn ? (
            <div className="h-4 w-4 rounded-full border-2 border-neutral-950 border-t-transparent animate-spin" />
          ) : (
            <svg className="h-4 w-4" viewBox="0 0 24 24" aria-hidden="true">
              <path
                fill="#4285F4"
                d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
              />
              <path
                fill="#34A853"
                d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
              />
              <path
                fill="#FBBC05"
                d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"
              />
              <path
                fill="#EA4335"
                d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
              />
            </svg>
          )}
          <span>Continue with Google</span>
        </button>
        ) : null}

        {provider.protocol === 'native' && provider.id === 'apple' && enabled('apple') ? (
        <button
          type="button"
          onClick={() => {
            void startSignIn(onAppleSignIn);
          }}
          disabled={isSigningIn}
          className="flex w-full items-center justify-center gap-2 rounded-lg border border-neutral-200 bg-white px-4 py-2.5 text-sm font-semibold text-neutral-950 transition hover:bg-neutral-50 disabled:opacity-60"
          title={t('auth.providerButtons.signInWithApple')}
        >
          {isSigningIn ? (
            <div className="h-4 w-4 rounded-full border-2 border-neutral-950 border-t-transparent animate-spin" />
          ) : (
            <svg className="h-4 w-4" viewBox="0 0 24 24" aria-hidden="true">
              <path
                fill="currentColor"
                d="M17.05 20.28c-.98.95-2.05.8-3.08.35-1.09-.46-2.09-.48-3.24 0-1.44.62-2.2.44-3.06-.35C2.79 15.25 3.51 7.59 9.05 7.31c1.35.07 2.29.74 3.08.8 1.18-.24 2.31-.93 3.57-.84 1.51.12 2.65.72 3.4 1.8-3.12 1.87-2.38 5.98.48 7.13-.57 1.5-1.31 2.99-2.54 4.09l.01-.01zM12.03 7.25c-.15-2.23 1.66-4.07 3.74-4.25.29 2.58-2.34 4.5-3.74 4.25z"
              />
            </svg>
          )}
          <span>Continue with Apple</span>
        </button>
        ) : null}

        {provider.protocol === 'native' && provider.id === 'microsoft' && showMicrosoftSignIn && enabled('microsoft') ? (
          <button
            type="button"
            onClick={() => {
              void startSignIn(onMicrosoftSignIn);
            }}
            disabled={isSigningIn}
            className="flex w-full items-center justify-center gap-2 rounded-lg border border-neutral-200 bg-white px-4 py-2.5 text-sm font-semibold text-neutral-950 transition hover:bg-neutral-50 disabled:opacity-60"
            title="Sign in with Microsoft"
          >
            {isSigningIn ? (
              <div className="h-4 w-4 rounded-full border-2 border-neutral-950 border-t-transparent animate-spin" />
            ) : (
              <svg className="h-4 w-4" viewBox="0 0 24 24" aria-hidden="true">
                <path fill="#F35325" d="M1 1h10v10H1z" />
                <path fill="#81BC06" d="M13 1h10v10H13z" />
                <path fill="#05A6F0" d="M1 13h10v10H1z" />
                <path fill="#FFBA08" d="M13 13h10v10H13z" />
              </svg>
            )}
            <span>Continue with Microsoft</span>
          </button>
        ) : null}

        {provider.protocol === 'native' && provider.id === 'facebook' && enabled('facebook') ? (
        <button
          type="button"
          onClick={() => {
            void startSignIn(onFacebookSignIn);
          }}
          disabled={isSigningIn}
          className="flex w-full items-center justify-center gap-2 rounded-lg border border-neutral-200 bg-white px-4 py-2.5 text-sm font-semibold text-neutral-950 transition hover:bg-neutral-50 disabled:opacity-60"
          title="Sign in with Facebook"
        >
          {isSigningIn ? (
            <div className="h-4 w-4 rounded-full border-2 border-neutral-950 border-t-transparent animate-spin" />
          ) : (
            <svg className="h-4 w-4" viewBox="0 0 24 24" aria-hidden="true">
              <path
                fill="currentColor"
                d="M24 12.07C24 5.4 18.63 0 12 0S0 5.4 0 12.07C0 18.1 4.39 23.1 10.13 24v-8.44H7.08v-3.49h3.05V9.41c0-3.03 1.79-4.7 4.53-4.7 1.31 0 2.68.24 2.68.24v2.97h-1.51c-1.49 0-1.95.93-1.95 1.88v2.26h3.32l-.53 3.49h-2.79V24C19.61 23.1 24 18.1 24 12.07z"
              />
            </svg>
          )}
          <span>Continue with Facebook</span>
        </button>
        ) : null}

        {provider.protocol === 'native' && provider.id === 'x' && enabled('x') ? (
        <button
          type="button"
          onClick={() => {
            void startSignIn(onXSignIn);
          }}
          disabled={isSigningIn}
          className="flex w-full items-center justify-center gap-2 rounded-lg border border-neutral-200 bg-white px-4 py-2.5 text-sm font-semibold text-neutral-950 transition hover:bg-neutral-50 disabled:opacity-60"
          title="Sign in with X"
        >
          {isSigningIn ? (
            <div className="h-4 w-4 rounded-full border-2 border-neutral-950 border-t-transparent animate-spin" />
          ) : (
            <svg className="h-4 w-4" viewBox="0 0 24 24" aria-hidden="true">
              <path
                fill="currentColor"
                d="M18.244 2H21l-6.56 7.497L22.157 22h-6.042l-4.73-6.18L5.98 22H3.22l7.016-8.017L2 2h6.195l4.276 5.593L18.244 2zm-2.12 18h1.527L7.37 3.895H5.73L16.124 20z"
              />
            </svg>
          )}
          <span>Continue with X</span>
        </button>
        ) : null}
        </Fragment>)}
        </div>
      </div>
    </Dialog>
  );
});

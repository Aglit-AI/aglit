import { useTypedTranslation } from '@/i18n';

interface AuthProviderButtonsProps {
  isSigningIn: boolean;
  onGoogleSignIn: () => void | Promise<void>;
  onAppleSignIn: () => void | Promise<void>;
  onMicrosoftSignIn: () => void | Promise<void>;
  onFacebookSignIn: () => void | Promise<void>;
  onXSignIn: () => void | Promise<void>;
  className?: string;
}

export function AuthProviderButtons({
  isSigningIn,
  onGoogleSignIn,
  onAppleSignIn,
  onMicrosoftSignIn,
  onFacebookSignIn,
  onXSignIn,
  className = '',
}: AuthProviderButtonsProps) {
  const { t } = useTypedTranslation();
  const showMicrosoftSignIn = false;

  return (
    <div className={`flex items-center gap-2 ${className}`.trim()}>
      <button
        onClick={() => {
          void onGoogleSignIn();
        }}
        disabled={isSigningIn}
        className="px-3 py-2 text-xs font-medium text-gray-700 bg-white hover:bg-gray-50 disabled:opacity-50 rounded-lg transition-colors flex items-center justify-center gap-1.5 shadow-sm border border-gray-200"
        title={t('auth.providerButtons.signInWithGoogle')}
      >
        {isSigningIn ? (
          <div className="w-4 h-4 border-2 border-blue-500 border-t-transparent rounded-full animate-spin" />
        ) : (
          <>
            <svg className="w-4 h-4" viewBox="0 0 24 24">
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
            {t('auth.providerButtons.google')}
          </>
        )}
      </button>
      <button
        onClick={() => {
          void onAppleSignIn();
        }}
        disabled={isSigningIn}
        className="px-3 py-2 text-xs font-medium text-white bg-black hover:bg-gray-900 disabled:opacity-50 rounded-lg transition-colors flex items-center justify-center gap-1.5 shadow-sm"
        title={t('auth.providerButtons.signInWithApple')}
      >
        {isSigningIn ? (
          <div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin" />
        ) : (
          <>
            <svg className="w-4 h-4" viewBox="0 0 24 24">
              <path
                fill="white"
                d="M17.05 20.28c-.98.95-2.05.8-3.08.35-1.09-.46-2.09-.48-3.24 0-1.44.62-2.2.44-3.06-.35C2.79 15.25 3.51 7.59 9.05 7.31c1.35.07 2.29.74 3.08.8 1.18-.24 2.31-.93 3.57-.84 1.51.12 2.65.72 3.4 1.8-3.12 1.87-2.38 5.98.48 7.13-.57 1.5-1.31 2.99-2.54 4.09l.01-.01zM12.03 7.25c-.15-2.23 1.66-4.07 3.74-4.25.29 2.58-2.34 4.5-3.74 4.25z"
              />
            </svg>
            {t('auth.providerButtons.apple')}
          </>
        )}
      </button>
      {showMicrosoftSignIn ? (
        <button
          onClick={() => {
            void onMicrosoftSignIn();
          }}
          disabled={isSigningIn}
          className="px-3 py-2 text-xs font-medium text-slate-100 bg-slate-800 hover:bg-slate-700 disabled:opacity-50 rounded-lg transition-colors flex items-center justify-center gap-1.5 shadow-sm border border-slate-600"
          title="Sign in with Microsoft"
        >
          {isSigningIn ? (
            <div className="w-4 h-4 border-2 border-slate-100 border-t-transparent rounded-full animate-spin" />
          ) : (
            <>
              <svg className="w-4 h-4" viewBox="0 0 24 24" aria-hidden="true">
                <path fill="#F35325" d="M1 1h10v10H1z" />
                <path fill="#81BC06" d="M13 1h10v10H13z" />
                <path fill="#05A6F0" d="M1 13h10v10H1z" />
                <path fill="#FFBA08" d="M13 13h10v10H13z" />
              </svg>
              Microsoft
            </>
          )}
        </button>
      ) : null}
      <button
        onClick={() => {
          void onFacebookSignIn();
        }}
        disabled={isSigningIn}
        className="px-3 py-2 text-xs font-medium text-white bg-[#1877F2] hover:bg-[#1669d8] disabled:opacity-50 rounded-lg transition-colors flex items-center justify-center gap-1.5 shadow-sm border border-[#155ec4]"
        title="Sign in with Facebook"
      >
        {isSigningIn ? (
          <div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin" />
        ) : (
          <>
            <svg className="w-4 h-4" viewBox="0 0 24 24">
              <path
                fill="white"
                d="M24 12.07C24 5.4 18.63 0 12 0S0 5.4 0 12.07C0 18.1 4.39 23.1 10.13 24v-8.44H7.08v-3.49h3.05V9.41c0-3.03 1.79-4.7 4.53-4.7 1.31 0 2.68.24 2.68.24v2.97h-1.51c-1.49 0-1.95.93-1.95 1.88v2.26h3.32l-.53 3.49h-2.79V24C19.61 23.1 24 18.1 24 12.07z"
              />
            </svg>
            Facebook
          </>
        )}
      </button>
      <button
        onClick={() => {
          void onXSignIn();
        }}
        disabled={isSigningIn}
        className="px-3 py-2 text-xs font-medium text-white bg-black hover:bg-zinc-900 disabled:opacity-50 rounded-lg transition-colors flex items-center justify-center gap-1.5 shadow-sm border border-zinc-700"
        title="Sign in with X"
      >
        {isSigningIn ? (
          <div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin" />
        ) : (
          <>
            <svg className="w-4 h-4" viewBox="0 0 24 24" aria-hidden="true">
              <path
                fill="currentColor"
                d="M18.244 2H21l-6.56 7.497L22.157 22h-6.042l-4.73-6.18L5.98 22H3.22l7.016-8.017L2 2h6.195l4.276 5.593L18.244 2zm-2.12 18h1.527L7.37 3.895H5.73L16.124 20z"
              />
            </svg>
            X
          </>
        )}
      </button>
    </div>
  );
}

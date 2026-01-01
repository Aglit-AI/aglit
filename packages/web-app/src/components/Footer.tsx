import { useTypedTranslation } from '../i18n';

export function Footer() {
  const { t } = useTypedTranslation();
  return (
    <footer className="relative z-10 flex-shrink-0 border-t border-blue-400/10 py-5  bg-slate-950/85 backdrop-blur-md">
      <div className="mx-auto max-w-7xl px-4 sm:px-6">
        <div className="home-page__footer flex flex-wrap items-center gap-3 text-blue-200/70">
          <p className="text-xs sm:text-sm text-left">
            {t('webApp.footer.copyright', { year: new Date().getFullYear() })}
          </p>
          <div className="ml-auto flex items-center gap-3 text-xs sm:text-sm">
            <a
              href="https://aglit.ai/privacy"
              className="text-sm font-medium text-blue-300/70 transition-colors duration-300 hover:text-cyan-300 hover:underline"
            >
              {t('webApp.footer.privacy')}
            </a>
            <a
              href="https://aglit.ai/terms"
              className="text-sm font-medium text-blue-300/70 transition-colors duration-300 hover:text-cyan-300 hover:underline"
            >
              {t('webApp.footer.terms')}
            </a>
          </div>
        </div>
      </div>
    </footer>
  );
}

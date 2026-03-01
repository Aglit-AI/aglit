import { useTypedTranslation } from '../i18n';

type FooterProps = {
  fixed?: boolean;
};

export function Footer({ fixed = false }: FooterProps) {
  const { t } = useTypedTranslation();
  const positionClasses = fixed ? 'fixed bottom-0 left-0 right-0 z-20' : 'relative z-10';

  return (
    <footer
      className={`${positionClasses} flex-shrink-0 border-t border-blue-400/10 bg-slate-950/85 py-5 backdrop-blur-md`}
    >
      <div className="mx-auto max-w-7xl px-4 sm:px-6">
        <div className="home-page__footer flex flex-wrap items-center gap-3 text-blue-200/70">
          <p className="text-xs sm:text-sm text-left">
            {t('webApp.footer.copyright', { year: new Date().getFullYear() })}
          </p>
          <div className="ml-auto flex items-center gap-3 text-xs sm:text-sm">
            <a
              href="https://aglit.ai/security"
              className="text-sm font-medium text-blue-300/70 transition-colors duration-300 hover:text-cyan-300 hover:underline"
            >
              Security
            </a>
            <a
              href="https://aglit.ai/blog"
              className="text-sm font-medium text-blue-300/70 transition-colors duration-300 hover:text-cyan-300 hover:underline"
            >
              Blog
            </a>
            <a
              href="https://aglit.ai/blog/topic/secure-computer-agent"
              className="text-sm font-medium text-blue-300/70 transition-colors duration-300 hover:text-cyan-300 hover:underline"
            >
              Secure Agent Guides
            </a>
            <a
              href="https://aglit.ai/blog/topic/browser-automation-security"
              className="text-sm font-medium text-blue-300/70 transition-colors duration-300 hover:text-cyan-300 hover:underline"
            >
              Automation Checklist
            </a>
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

import { SOCIAL_LINKS } from '@aglit-ai/types';

import { useTypedTranslation } from '../i18n';

type FooterProps = {
  fixed?: boolean;
};

function SocialBrandIcon({ linkKey }: { linkKey: string }) {
  switch (linkKey) {
    case 'discord':
      return (
        <svg viewBox="0 0 24 24" className="h-4 w-4" fill="currentColor" aria-hidden="true">
          <path d="M18.9 5.8a15.8 15.8 0 0 0-3.9-1.2l-.2.4-.4 1c-1.6-.2-3.2-.2-4.8 0l-.4-1-.2-.4A15.8 15.8 0 0 0 5.1 5.8C2.8 9.3 2.2 12.8 2.5 16.3a16 16 0 0 0 4.8 2.4l1-1.6c-.6-.2-1.2-.6-1.8-.9l.4-.3.3-.2c3.2 1.5 6.6 1.5 9.8 0l.3.3.4.2c-.6.4-1.2.7-1.8 1l1 1.5a16 16 0 0 0 4.8-2.4c.4-4-.7-7.5-3-10.5ZM9.6 14.3c-.9 0-1.6-.8-1.6-1.8s.7-1.8 1.6-1.8c.9 0 1.6.8 1.6 1.8s-.7 1.8-1.6 1.8Zm4.8 0c-.9 0-1.6-.8-1.6-1.8s.7-1.8 1.6-1.8c.9 0 1.6.8 1.6 1.8s-.7 1.8-1.6 1.8Z" />
        </svg>
      );
    case 'reddit':
      return (
        <svg viewBox="0 0 24 24" className="h-4 w-4" fill="currentColor" aria-hidden="true">
          <path d="M19.2 10.2a2.2 2.2 0 0 0-1.5.6 6.8 6.8 0 0 0-4.9-1.8l1-3.1 2.6.6a1.7 1.7 0 1 0 .3-1.2l-3.3-.8a.7.7 0 0 0-.9.5l-1.2 3.8a6.8 6.8 0 0 0-5 1.8 2.2 2.2 0 1 0-.8 4.3v.2c0 2.6 2.9 4.7 6.5 4.7s6.5-2.1 6.5-4.7v-.2a2.2 2.2 0 1 0 .7-4.4Zm-8.3 5.1c-.5 0-.9-.4-.9-.9s.4-.8.9-.8.9.4.9.8-.4.9-.9.9Zm3.3 2c-.6.6-1.4.8-2.2.8-.9 0-1.7-.2-2.2-.8a.6.6 0 0 1 .9-.9c.3.3.8.5 1.3.5s1-.2 1.4-.5a.6.6 0 0 1 .8 0c.2.3.2.7 0 .9Zm-.1-2c-.5 0-.9-.4-.9-.9s.4-.8.9-.8.9.4.9.8-.4.9-.9.9Z" />
        </svg>
      );
    case 'tiktok':
      return (
        <svg viewBox="0 0 24 24" className="h-4 w-4" fill="currentColor" aria-hidden="true">
          <path d="M14.7 3h2.4a4.6 4.6 0 0 0 3 3v2.5a6.7 6.7 0 0 1-3-.9v6.3a5.8 5.8 0 1 1-5.8-5.8l.7.1v2.4h-.7a3.3 3.3 0 1 0 3.3 3.3V3Z" />
        </svg>
      );
    case 'instagram':
      return (
        <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" aria-hidden="true">
          <rect
            x="4"
            y="4"
            width="16"
            height="16"
            rx="4.5"
            stroke="currentColor"
            strokeWidth="1.8"
          />
          <circle cx="12" cy="12" r="3.5" stroke="currentColor" strokeWidth="1.8" />
          <circle cx="16.8" cy="7.3" r="1" fill="currentColor" />
        </svg>
      );
    case 'youtube':
      return (
        <svg viewBox="0 0 24 24" className="h-4 w-4" fill="currentColor" aria-hidden="true">
          <path d="M21.3 8.5a2.7 2.7 0 0 0-1.9-1.9C17.8 6.2 12 6.2 12 6.2s-5.8 0-7.4.4a2.7 2.7 0 0 0-1.9 1.9C2.3 10.1 2.3 12 2.3 12s0 1.9.4 3.5a2.7 2.7 0 0 0 1.9 1.9c1.6.4 7.4.4 7.4.4s5.8 0 7.4-.4a2.7 2.7 0 0 0 1.9-1.9c.4-1.6.4-3.5.4-3.5s0-1.9-.4-3.5ZM10.2 14.8V9.2l4.8 2.8-4.8 2.8Z" />
        </svg>
      );
    default:
      return (
        <span className="text-[10px] font-semibold uppercase tracking-wide">
          {linkKey.slice(0, 2)}
        </span>
      );
  }
}

export function Footer(_props: FooterProps) {
  const { t } = useTypedTranslation();
  const positionClasses = 'fixed bottom-0 left-0 right-0 z-20';

  return (
    <footer
      className={`${positionClasses} flex-shrink-0 border-t border-blue-400/10 bg-slate-950/85 py-5 backdrop-blur-md`}
    >
      <div className="mx-auto max-w-7xl px-4 sm:px-6">
        <div className="home-page__footer grid grid-cols-1 items-center gap-3 text-blue-200/70 md:grid-cols-[1fr_auto_1fr] md:gap-4">
          <p className="text-center text-xs sm:text-sm md:text-left">
            {t('webApp.footer.copyright', { year: new Date().getFullYear() })}
          </p>

          <div className="flex items-center justify-center gap-2">
            {SOCIAL_LINKS.map(link => (
              <a
                key={link.key}
                href={link.url}
                target="_blank"
                rel="noopener noreferrer"
                aria-label={link.label}
                title={link.label}
                className="group flex h-8 w-8 items-center justify-center rounded-lg border border-sky-300/25 bg-slate-900/80 text-blue-100/90 shadow-[0_8px_18px_-12px_rgba(56,189,248,0.7)] transition-all duration-300 hover:-translate-y-0.5 hover:border-cyan-300/60 hover:bg-sky-500/20 hover:text-cyan-100"
              >
                <SocialBrandIcon linkKey={link.key} />
              </a>
            ))}
          </div>

          <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-xs sm:text-sm md:justify-end md:justify-self-end">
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

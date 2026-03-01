import { useTypedTranslation } from '../i18n';

type LogoBadgeProps = {
  variant?: 'default' | 'hero';
  className?: string;
};

export const LogoBadge = ({ variant = 'default', className = '' }: LogoBadgeProps) => {
  const { t } = useTypedTranslation();
  const isHero = variant === 'hero';

  const wrapperClasses = isHero
    ? 'inline-flex items-center gap-3 rounded-full border border-blue-400/35 bg-gradient-to-r from-blue-500/20 via-slate-800/20 to-blue-500/20 px-6 py-3 backdrop-blur-2xl shadow-[0_0_40px_rgba(56,189,248,0.3)] transition-all duration-500 hover:shadow-[0_0_80px_rgba(56,189,248,0.6)]'
    : 'inline-flex items-center gap-2.5 rounded-full border border-blue-400/30 bg-gradient-to-r from-blue-500/18 via-slate-900/18 to-blue-500/18 px-3.5 py-1.5 backdrop-blur-lg';

  const imageClasses = isHero
    ? 'h-6 w-6 brightness-0 invert transition-transform duration-700 group-hover:scale-110 group-hover:rotate-[360deg]'
    : 'h-4 w-4 brightness-0 invert';

  const textClasses = isHero
    ? 'text-sm font-semibold uppercase tracking-[0.42em] bg-gradient-to-r from-blue-200 via-cyan-200 to-slate-100 bg-clip-text text-transparent drop-shadow-[0_0_30px_rgba(148,197,255,0.65)]'
    : 'text-[0.55rem] font-semibold uppercase tracking-[0.36em] text-blue-100/90';

  return (
    <span className={`group ${wrapperClasses} ${className}`}>
      <img src="/logo-icon.png" alt={t('webApp.brandName')} className={imageClasses} />
      <span className={textClasses}>{t('webApp.brandName')}</span>
    </span>
  );
};

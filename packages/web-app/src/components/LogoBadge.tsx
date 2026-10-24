import { useTypedTranslation } from '../i18n';

type LogoBadgeProps = {
  variant?: 'default' | 'hero';
  className?: string;
};

export const LogoBadge = ({ variant = 'default', className = '' }: LogoBadgeProps) => {
  const { t } = useTypedTranslation();
  const isHero = variant === 'hero';

  const wrapperClasses = isHero
    ? 'inline-flex items-center gap-3 rounded-full border border-black/15 bg-white px-6 py-3 text-black shadow-[0_18px_48px_rgba(0,0,0,0.08)] backdrop-blur-2xl transition-all duration-500 hover:-translate-y-0.5 hover:border-black/30'
    : 'inline-flex items-center gap-2.5 rounded-full border border-black/12 bg-white px-3.5 py-1.5 text-black shadow-[0_10px_28px_rgba(0,0,0,0.06)] backdrop-blur-lg';

  const imageClasses = isHero
    ? 'h-6 w-6 object-contain transition-transform duration-700 group-hover:scale-110'
    : 'h-4 w-4 object-contain';

  const textClasses = isHero
    ? 'text-sm font-semibold uppercase tracking-[0.42em] text-black'
    : 'text-[0.55rem] font-semibold uppercase tracking-[0.36em] text-black/55';

  return (
    <span className={`group ${wrapperClasses} ${className}`}>
      <img src="/logo-icon.png" alt={t('webApp.brandName')} className={imageClasses} />
      <span className={textClasses}>{t('webApp.brandName')}</span>
    </span>
  );
};

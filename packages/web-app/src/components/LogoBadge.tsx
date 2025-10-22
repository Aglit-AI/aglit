type LogoBadgeProps = {
  variant?: 'default' | 'hero';
};

export const LogoBadge = ({ variant = 'default' }: LogoBadgeProps) => {
  const isHero = variant === 'hero';

  const badgeBoxClasses = isHero
    ? 'flex h-16 w-16 items-center justify-center rounded-3xl bg-gradient-to-br from-sky-400 via-blue-500 to-indigo-500 shadow-[0_0_45px_rgba(56,189,248,0.55)] p-1'
    : 'flex h-10 w-10 items-center justify-center rounded-2xl bg-gradient-to-br from-sky-400 via-blue-500 to-indigo-500 shadow-[0_0_30px_rgba(56,189,248,0.45)] p-0.5';

  const containerGap = isHero ? 'gap-4' : 'gap-3';

  const imageClasses = isHero
    ? 'h-full w-full rounded-2xl object-contain brightness-110'
    : 'h-full w-full rounded-lg object-contain brightness-110';

  return (
    <div className={`flex items-center ${containerGap}`}>
      <div className={badgeBoxClasses}>
        <img src="/logo.png" alt="Aglit AI" className={imageClasses} />
      </div>
      <div className={`${isHero ? 'leading-tight' : 'leading-tight'}`}>
        <div
          className={`${isHero ? 'text-xs' : 'text-[10px]'} font-semibold uppercase tracking-[0.48em] text-slate-400`}
        >
          Aglit
        </div>
        <div className={`${isHero ? 'text-2xl' : 'text-lg'} font-semibold text-slate-100`}>Aglit AI</div>
      </div>
    </div>
  );
};

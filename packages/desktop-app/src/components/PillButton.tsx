import { ButtonHTMLAttributes, memo, ReactNode } from 'react';

type PillButtonWidth = 'auto' | 'fixed';

interface PillButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  active?: boolean;
  badge?: ReactNode;
  count?: number | string;
  width?: PillButtonWidth;
}

export const PillButton = memo(function PillButton({
  active = false,
  badge,
  count,
  width = 'fixed',
  className = '',
  type = 'button',
  children,
  ...rest
}: PillButtonProps) {
  const baseClasses =
    'inline-flex items-center justify-between rounded-full border px-3 py-1.5 text-xs font-medium tracking-wide transition-all duration-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-sky-500 focus-visible:ring-offset-slate-950';
  const widthClass = width === 'fixed' ? 'w-32' : '';
  const paletteClasses = active
    ? 'border-sky-400/80 bg-gradient-to-r from-sky-500 via-sky-600 to-blue-600 text-white shadow-lg shadow-sky-500/25'
    : 'border-slate-700/70 bg-slate-900/70 text-slate-100 hover:border-slate-400 hover:bg-slate-800/70';

  return (
    <button
      type={type}
      className={`${baseClasses} ${widthClass} ${paletteClasses} ${className}`.trim()}
      {...rest}
    >
      <span className="truncate">{children}</span>
      {badge ? (
        <span className="ml-2 shrink-0 text-[10px] uppercase tracking-wider text-white/80">
          {badge}
        </span>
      ) : typeof count !== 'undefined' ? (
        <span
          className={`ml-2 shrink-0 text-[10px] uppercase tracking-wider ${
            active ? 'text-white/80' : 'text-slate-400'
          }`}
        >
          {count}
        </span>
      ) : null}
    </button>
  );
});

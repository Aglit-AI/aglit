import { type CSSProperties, type ReactNode } from 'react';
import './liquid-glass.css';

/** A liquid-glass surface that follows the app's light or dark theme (see liquid-glass.css). */
export function LiquidGlass({ children, className = '', style, as: Tag = 'section', ...rest }: {
  children: ReactNode;
  className?: string;
  style?: CSSProperties;
  as?: 'section' | 'div';
} & Omit<React.HTMLAttributes<HTMLElement>, 'style' | 'className' | 'children'>) {
  return <Tag {...rest} style={style} className={`aglit-glass ${className}`}>{children}</Tag>;
}

/** Size and press behaviour shared by glass buttons; add one of the colour classes below. */
export const glassButtonClass =
  'aglit-glass-button inline-flex min-h-9 min-w-0 items-center justify-center gap-1.5 rounded-full px-3.5 text-[13px] font-semibold ' +
  'active:scale-[0.96] hover:enabled:brightness-105 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 ' +
  'disabled:cursor-not-allowed disabled:opacity-45';

/** The primary action: dark glass in light mode, light glass in dark mode. */
export const glassPrimaryClass = 'aglit-glass-primary';
/** The secondary action: clear glass. */
export const glassSecondaryClass = 'aglit-glass-secondary';
/** Completing a review. */
export const glassSuccessClass = 'aglit-glass-success';

/** Inputs on glass. */
export const glassFieldClass =
  'aglit-glass-inset block w-full rounded-xl px-3 py-2 text-base focus:outline-none focus:ring-2 focus:ring-sky-400/60 sm:text-sm';

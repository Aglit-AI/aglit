import { type CSSProperties, type ReactNode } from 'react';

/*
 * Liquid glass for cards that float over a live screen or a chat: a translucent
 * fill, a lit gradient rim painted into the 1px border, an inner specular line,
 * a soft sheen across the top and a deep shadow, over a saturated blur. The card
 * stays light on any background, so the app's light-theme tokens are pinned inside
 * it and its text keeps AA contrast.
 */
const SPRING = 'cubic-bezier(0.34, 1.56, 0.64, 1)';

const LIGHT_TOKENS = {
  colorScheme: 'light',
  '--aglit-color-surface': '#ffffff', '--aglit-color-surface-rgb': '255 255 255',
  '--aglit-color-raised': '#f5f5f5', '--aglit-color-raised-rgb': '245 245 245',
  '--aglit-color-text': '#171717', '--aglit-color-text-rgb': '23 23 23',
  '--aglit-color-secondary': '#525252', '--aglit-color-border': '#d4d4d4',
  '--aglit-color-primary': '#171717', '--aglit-color-on-primary': '#ffffff',
  '--aglit-color-link': '#075985', '--aglit-color-focus': '#171717',
  '--aglit-color-success': '#166534', '--aglit-color-success-surface': '#dcfce7', '--aglit-color-on-success': '#ffffff',
  '--aglit-color-warning': '#854d0e', '--aglit-color-danger': '#991b1b', '--aglit-color-info': '#075985',
  '--aglit-color-accent': '#2563eb', '--aglit-color-on-accent': '#ffffff',
  '--aglit-color-accent-surface': '#e8f0fd', '--aglit-color-accent-border': '#bdcfee',
  '--aglit-color-code': '#f5f5f5', '--aglit-color-on-code': '#29292e',
} as CSSProperties;

const blur = 'blur(28px) saturate(190%) brightness(1.05)';
const glassSurface: CSSProperties = {
  ...LIGHT_TOKENS,
  color: '#0a0a0a',
  border: '1px solid transparent',
  background: [
    'linear-gradient(180deg, rgb(255 255 255 / 0.8), rgb(246 248 252 / 0.66)) padding-box',
    'linear-gradient(180deg, rgb(255 255 255 / 0.98) 0%, rgb(255 255 255 / 0.42) 38%, rgb(15 23 42 / 0.12) 72%, rgb(255 255 255 / 0.6) 100%) border-box',
  ].join(', '),
  boxShadow: [
    'inset 0 1px 0 rgb(255 255 255 / 0.92)',
    'inset 0 -1px 1px rgb(255 255 255 / 0.3)',
    'inset 0 0 0 0.5px rgb(255 255 255 / 0.4)',
    '0 1px 2px rgb(15 23 42 / 0.06)',
    '0 22px 48px -16px rgb(15 23 42 / 0.5)',
  ].join(', '),
  backdropFilter: blur,
  WebkitBackdropFilter: blur,
};

export function LiquidGlass({ children, className = '', style, as: Tag = 'section', ...rest }: {
  children: ReactNode;
  className?: string;
  style?: CSSProperties;
  as?: 'section' | 'div';
} & Omit<React.HTMLAttributes<HTMLElement>, 'style' | 'className' | 'children'>) {
  return <Tag {...rest} style={{ ...glassSurface, ...style }} className={`relative isolate ${className}`}>
    <span aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-0 -z-10 h-2/3 rounded-[inherit]"
      style={{ background: 'radial-gradient(120% 70% at 50% -10%, rgb(255 255 255 / 0.6), transparent 65%)' }} />
    {children}
  </Tag>;
}

const pressable: CSSProperties = { transition: `transform 420ms ${SPRING}, box-shadow 200ms ease, filter 200ms ease` };

/** Dark glass: the primary action on a glass card. */
export const glassPrimaryStyle: CSSProperties = {
  ...pressable,
  color: '#fff',
  background: 'linear-gradient(180deg, #34343a 0%, #0c0c0d 60%, #000 100%)',
  boxShadow: '0 12px 26px -12px rgb(0 0 0 / 0.65), inset 0 1px 0 rgb(255 255 255 / 0.26), inset 0 -1px 0 rgb(255 255 255 / 0.06)',
};

/** Clear glass: the secondary action on a glass card. */
export const glassSecondaryStyle: CSSProperties = {
  ...pressable,
  color: '#171717',
  border: '1px solid transparent',
  background: [
    'linear-gradient(180deg, rgb(255 255 255 / 0.95), rgb(255 255 255 / 0.7)) padding-box',
    'linear-gradient(180deg, rgb(255 255 255 / 1), rgb(15 23 42 / 0.12)) border-box',
  ].join(', '),
  boxShadow: '0 1px 2px rgb(15 23 42 / 0.06), 0 8px 20px -12px rgb(15 23 42 / 0.35), inset 0 1px 0 rgb(255 255 255 / 0.95)',
};

/** Green glass for completing a review. */
export const glassSuccessStyle: CSSProperties = {
  ...pressable,
  color: '#fff',
  background: 'linear-gradient(180deg, #22a35a 0%, #15803d 60%, #116b33 100%)',
  boxShadow: '0 12px 26px -12px rgb(21 128 61 / 0.7), inset 0 1px 0 rgb(255 255 255 / 0.3)',
};

export const glassButtonClass =
  'inline-flex min-h-11 min-w-0 items-center justify-center gap-1.5 rounded-full px-4 text-sm font-semibold ' +
  'active:scale-[0.96] hover:enabled:brightness-105 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 ' +
  'disabled:cursor-not-allowed disabled:opacity-45';

/** Inputs on glass: frosted, with a lit rim. */
export const glassFieldClass =
  'block w-full rounded-2xl border border-white/70 bg-white/70 px-3 py-2 text-base text-neutral-950 shadow-[inset_0_1px_2px_rgba(15,23,42,0.08)] ' +
  'placeholder:text-neutral-500 focus:outline-none focus:ring-2 focus:ring-sky-400/60 sm:text-sm';

import React, { memo } from 'react';

interface GradientButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  children: React.ReactNode;
  onClick?: React.MouseEventHandler<HTMLButtonElement>;
  variant?: 'primary' | 'primary-light' | 'secondary';
  size?: 'sm' | 'md' | 'lg';
  className?: string;
  disabled?: boolean;
}

export const GradientButton = memo(function GradientButton({
  children,
  onClick,
  variant = 'primary',
  size = 'md',
  className = '',
  disabled = false,
  type,
  ...props
}: GradientButtonProps) {
  const baseClasses =
    'inline-flex items-center gap-2 rounded-lg font-medium transition-all duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-1 focus-visible:ring-sky-400 dark:focus-visible:ring-offset-neutral-900 flex-shrink-0 whitespace-nowrap';

  const enabledVariantClasses: Record<NonNullable<GradientButtonProps['variant']>, string> = {
    primary:
      'sidebar-selected text-white shadow-lg hover:shadow-xl hover:-translate-y-0.5 active:translate-y-0 transition-transform',
    'primary-light':
      'bg-gradient-to-r from-sky-100 via-blue-100 to-indigo-100 dark:from-sky-900/25 dark:via-blue-900/25 dark:to-indigo-900/25 border border-sky-200/60 dark:border-sky-700/40 text-sky-700 dark:text-sky-300 shadow-sm hover:from-sky-200 hover:via-blue-200 hover:to-indigo-200 dark:hover:from-sky-800/35 dark:hover:via-blue-800/35 dark:hover:to-indigo-800/35 hover:shadow-md hover:-translate-y-0.5 active:translate-y-0 transition-transform',
    secondary:
      'bg-gradient-to-r from-sky-50 via-blue-50 to-cyan-50 dark:from-sky-900/40 dark:via-blue-900/40 dark:to-cyan-900/40 border border-sky-300/70 dark:border-sky-600/50 text-sky-700 dark:text-sky-300 shadow-sm hover:from-sky-100 hover:via-blue-100 hover:to-cyan-100 dark:hover:from-sky-800/50 dark:hover:via-blue-800/50 dark:hover:to-cyan-800/50 hover:shadow-md hover:-translate-y-0.5 active:translate-y-0 transition-transform',
  };

  const disabledVariantClasses: Record<NonNullable<GradientButtonProps['variant']>, string> = {
    primary:
      'bg-neutral-300/80 dark:bg-neutral-700/70 text-neutral-500 dark:text-neutral-400 border border-neutral-200/80 dark:border-neutral-700/60 cursor-not-allowed shadow-none',
    'primary-light':
      'bg-neutral-200/80 dark:bg-neutral-800/70 text-neutral-500 dark:text-neutral-400 border border-neutral-200/80 dark:border-neutral-700/60 cursor-not-allowed shadow-none',
    secondary:
      'bg-neutral-200/80 dark:bg-neutral-800/70 text-neutral-500 dark:text-neutral-400 border border-neutral-200/80 dark:border-neutral-700/60 cursor-not-allowed shadow-none',
  };

  const sizeClasses = {
    sm: 'px-2.5 py-1.5 text-xs',
    md: 'px-3.5 py-2 text-sm',
    lg: 'px-5 py-3 text-base',
  } as const;

  const variantClasses = disabled
    ? disabledVariantClasses[variant]
    : `${enabledVariantClasses[variant]} motion-safe:transform-gpu`;

  return (
    <button
      {...props}
      type={type ?? 'button'}
      onClick={disabled ? undefined : onClick}
      disabled={disabled}
      className={`${baseClasses} ${variantClasses} ${sizeClasses[size]} ${className}`}
    >
      {children}
    </button>
  );
});

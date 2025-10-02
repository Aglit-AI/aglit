import React from 'react';

interface GradientButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  children: React.ReactNode;
  onClick?: () => void;
  variant?: 'primary' | 'primary-light' | 'secondary';
  size?: 'sm' | 'md' | 'lg';
  className?: string;
  disabled?: boolean;
}

export function GradientButton({
  children,
  onClick,
  variant = 'primary',
  size = 'md',
  className = '',
  disabled = false,
  ...props
}: GradientButtonProps) {
  const baseClasses =
    'inline-flex items-center gap-2 rounded-lg font-medium transition-all duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-1 focus-visible:ring-sky-400 dark:focus-visible:ring-offset-neutral-900';

  const enabledVariantClasses: Record<NonNullable<GradientButtonProps['variant']>, string> = {
    primary:
      'sidebar-selected text-white shadow-lg hover:shadow-xl hover:-translate-y-0.5 active:translate-y-0 transition-transform',
    'primary-light':
      'bg-gradient-to-r from-sky-100 via-blue-100 to-indigo-100 dark:from-sky-900/25 dark:via-blue-900/25 dark:to-indigo-900/25 border border-sky-200/60 dark:border-sky-700/40 text-sky-700 dark:text-sky-300 shadow-sm hover:from-sky-200 hover:via-blue-200 hover:to-indigo-200 dark:hover:from-sky-800/35 dark:hover:via-blue-800/35 dark:hover:to-indigo-800/35 hover:shadow-md hover:-translate-y-0.5 active:translate-y-0 transition-transform',
    secondary:
      'bg-gradient-to-r from-gray-100 via-slate-100 to-gray-100 dark:from-gray-800/30 dark:via-slate-800/30 dark:to-gray-800/30 border border-gray-200/70 dark:border-gray-700/50 text-gray-700 dark:text-gray-200 shadow-sm hover:from-gray-200 hover:via-slate-200 hover:to-gray-200 dark:hover:from-gray-700/40 dark:hover:via-slate-700/40 dark:hover:to-gray-700/40 hover:shadow-md hover:-translate-y-0.5 active:translate-y-0 transition-transform'
  };

  const disabledVariantClasses: Record<NonNullable<GradientButtonProps['variant']>, string> = {
    primary:
      'bg-neutral-300/80 dark:bg-neutral-700/70 text-neutral-500 dark:text-neutral-400 border border-neutral-200/80 dark:border-neutral-700/60 cursor-not-allowed shadow-none',
    'primary-light':
      'bg-neutral-200/80 dark:bg-neutral-800/70 text-neutral-500 dark:text-neutral-400 border border-neutral-200/80 dark:border-neutral-700/60 cursor-not-allowed shadow-none',
    secondary:
      'bg-neutral-200/80 dark:bg-neutral-800/70 text-neutral-500 dark:text-neutral-400 border border-neutral-200/80 dark:border-neutral-700/60 cursor-not-allowed shadow-none'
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
      onClick={disabled ? undefined : onClick}
      disabled={disabled}
      className={`${baseClasses} ${variantClasses} ${sizeClasses[size]} ${className}`}
      {...props}
    >
      {children}
    </button>
  );
}

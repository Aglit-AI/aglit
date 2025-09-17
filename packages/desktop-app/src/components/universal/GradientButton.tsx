import React from 'react';

interface GradientButtonProps {
  children: React.ReactNode;
  onClick?: () => void;
  variant?: 'light' | 'dark' | 'subtle';
  size?: 'sm' | 'md' | 'lg';
  className?: string;
  disabled?: boolean;
}

export function GradientButton({
  children,
  onClick,
  variant = 'light',
  size = 'md',
  className = '',
  disabled = false,
}: GradientButtonProps) {
  const baseClasses =
    'inline-flex items-center gap-2 rounded-lg font-medium transition-all duration-300 transform hover:scale-105';

  const variantClasses = {
    light: 'sidebar-selected text-white hover:shadow-xl shadow-lg',
    dark: 'bg-gradient-to-r from-sky-700 to-indigo-700 hover:from-sky-800 hover:to-indigo-800 text-white shadow-lg',
    subtle:
      'bg-gradient-to-r from-sky-100 via-blue-100 to-indigo-100 dark:from-sky-900/25 dark:via-blue-900/25 dark:to-indigo-900/25 border border-sky-200/60 dark:border-sky-700/40 text-sky-700 dark:text-sky-300 hover:from-sky-200 hover:via-blue-200 hover:to-indigo-200 dark:hover:from-sky-800/35 dark:hover:via-blue-800/35 dark:hover:to-indigo-800/35',
  };

  const sizeClasses = {
    sm: 'px-2 py-1 text-xs',
    md: 'px-3 py-2 text-sm',
    lg: 'px-4 py-3 text-base',
  };

  const disabledClasses = disabled ? 'opacity-50 cursor-not-allowed hover:scale-100' : '';

  return (
    <button
      onClick={disabled ? undefined : onClick}
      disabled={disabled}
      className={`${baseClasses} ${variantClasses[variant]} ${sizeClasses[size]} ${disabledClasses} ${className}`}
    >
      {children}
    </button>
  );
}

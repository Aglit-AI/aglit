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
    dark: 'bg-gradient-to-r from-emerald-700 to-blue-700 hover:from-emerald-800 hover:to-blue-800 text-white shadow-lg',
    subtle:
      'bg-gradient-to-r from-emerald-100 via-cyan-100 to-blue-100 dark:from-emerald-900/30 dark:via-cyan-900/30 dark:to-blue-900/30 border border-emerald-300/50 dark:border-emerald-600/30 text-emerald-700 dark:text-emerald-300 hover:from-emerald-200 hover:via-cyan-200 hover:to-blue-200 dark:hover:from-emerald-800/40 dark:hover:via-cyan-800/40 dark:hover:to-blue-800/40',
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

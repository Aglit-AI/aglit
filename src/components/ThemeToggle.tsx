import React from 'react';
import { Sun, Moon } from 'lucide-react';
import { useThemeStore } from '../stores/themeStore';

interface ThemeToggleProps {
  className?: string;
  size?: 'sm' | 'md' | 'lg';
}

export function ThemeToggle({ className = "", size = 'md' }: ThemeToggleProps) {
  const { theme, toggleTheme } = useThemeStore();
  
  const sizeClasses = {
    sm: 'w-8 h-8',
    md: 'w-10 h-10', 
    lg: 'w-12 h-12'
  };
  
  const iconSizes = {
    sm: 16,
    md: 18,
    lg: 20
  };

  return (
    <button
      onClick={toggleTheme}
      className={`
        ${sizeClasses[size]}
        grid place-items-center rounded-2xl transition-all duration-200
        bg-cream-100 hover:bg-warm-200 border border-warm-300
        dark:bg-dark-surface-200 dark:hover:bg-dark-surface-300 dark:border-dark-surface-400
        text-warm-800 dark:text-dark-bg-700
        shadow-sm hover:shadow-md
        ${className}
      `}
      title={`Switch to ${theme === 'light' ? 'dark' : 'light'} mode`}
    >
      {theme === 'light' ? (
        <Moon size={iconSizes[size]} />
      ) : (
        <Sun size={iconSizes[size]} />
      )}
    </button>
  );
}
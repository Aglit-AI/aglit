import React from 'react';

interface BackgroundProps {
  className?: string;
}

export function Background({ className = "" }: BackgroundProps) {
  return (
    <div className={`absolute inset-0 -z-10 bg-gradient-to-br from-cream-50 via-cream-100 to-warm-200 dark:from-dark-bg-50 dark:via-dark-surface-100 dark:to-dark-surface-200 ${className}`} style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}>
      {/* Subtle pattern overlay */}
      <div className="absolute inset-0 opacity-30 bg-gradient-to-br from-transparent via-accent-yellow/5 to-warm-300/20 dark:via-accent-yellow/10 dark:to-dark-surface-300/20" />
    </div>
  );
}

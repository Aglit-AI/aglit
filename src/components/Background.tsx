import React from 'react';

interface BackgroundProps {
  className?: string;
}

export function Background({ className = "" }: BackgroundProps) {
  return (
    <div className={`absolute inset-0 -z-10 bg-gradient-to-br from-cream-50 via-cream-100 to-warm-200 dark:from-dark-bg-50 dark:via-dark-surface-100 dark:to-dark-surface-200 ${className}`} style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}>
      {/* Subtle pattern overlay */}
      <div className="absolute inset-0 opacity-30 bg-gradient-to-br from-transparent via-accent-yellow/5 to-warm-300/20 dark:via-accent-yellow/10 dark:to-dark-surface-300/20" />
      
      {/* Decorative yellow shapes */}
      <div className="absolute inset-0 overflow-hidden">
        {/* Top left accent */}
        <div className="absolute top-20 left-32 w-32 h-32 bg-accent-yellow/8 rounded-full blur-xl animate-pulse" />
        
        {/* Top right geometric shape */}
        <div className="absolute top-16 right-24 w-24 h-24 bg-accent-yellow/6 rotate-45 blur-lg" />
        
        {/* Bottom left triangle */}
        <div className="absolute bottom-32 left-16 w-0 h-0 border-l-[40px] border-l-transparent border-r-[40px] border-r-transparent border-b-[60px] border-b-accent-yellow/10 blur-sm" />
        
        {/* Center right circle */}
        <div className="absolute top-1/2 right-12 w-20 h-20 bg-accent-yellow/5 rounded-full blur-lg animate-pulse" style={{ animationDelay: '2s' }} />
        
        {/* Bottom center accent */}
        <div className="absolute bottom-20 left-1/2 transform -translate-x-1/2 w-40 h-16 bg-accent-yellow/4 rounded-full blur-xl" />
        
        {/* Small floating dots */}
        <div className="absolute top-1/3 left-1/4 w-3 h-3 bg-accent-yellow/20 rounded-full animate-bounce" style={{ animationDelay: '1s' }} />
        <div className="absolute top-2/3 right-1/3 w-2 h-2 bg-accent-yellow/15 rounded-full animate-bounce" style={{ animationDelay: '3s' }} />
        <div className="absolute top-1/2 left-1/3 w-4 h-4 bg-accent-yellow/10 rounded-full animate-bounce" style={{ animationDelay: '4s' }} />
      </div>
    </div>
  );
}

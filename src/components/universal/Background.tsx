import React from 'react';

interface BackgroundProps {
  className?: string;
}

export function Background({ className = "" }: BackgroundProps) {
  return (
    <div className={`absolute inset-0 -z-10 ${className}`} style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}>
      {/* Solid backgrounds (no gradients) */}
      <div className="absolute inset-0 dark:hidden" style={{ backgroundColor: '#FFFFFF' }} />
      <div className="hidden dark:block absolute inset-0" style={{ backgroundColor: '#0f0f10' }} />
    </div>
  );
}

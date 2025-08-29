import React from 'react';

interface BackgroundProps {
  className?: string;
}

export function Background({ className = "" }: BackgroundProps) {
  return (
    <div className={`absolute inset-0 -z-10 ${className}`} style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}>
      {/* Light mode radial hero background */}
      <div
        className="absolute inset-0 dark:hidden"
        style={{
          background: "radial-gradient(80% 80% at 10% -10%, #FFF7DA 0%, #F6E8CC 40%, #FFFFFF 100%)"
        }}
      />

      {/* Dark mode soft vertical gradient */}
      <div className="hidden dark:block absolute inset-0 bg-gradient-to-b from-dark-bg-50 via-dark-surface-100 to-dark-surface-200" />

      {/* Subtle grid overlay (light only) */}
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 opacity-[0.12] dark:opacity-0"
        style={{
          backgroundImage:
            'linear-gradient(to right, rgba(0,0,0,.06) 1px, transparent 1px), linear-gradient(to bottom, rgba(0,0,0,.06) 1px, transparent 1px)',
          backgroundSize: '28px 28px'
        }}
      />

      {/* Soft radial highlights (light) */}
      <div className="absolute -top-24 left-1/2 -translate-x-1/2 w-[720px] h-[420px] rounded-full bg-[#F2C94C]/18 blur-3xl dark:hidden" />
      <div className="absolute bottom-[-160px] right-[-100px] w-[520px] h-[520px] rounded-full bg-[#F6E8CC]/20 blur-3xl dark:hidden" />
    </div>
  );
}

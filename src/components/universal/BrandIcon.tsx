import React from 'react';

interface BrandIconProps {
  small?: boolean;
  className?: string;
}

export function BrandIcon({ small = false, className = '' }: BrandIconProps) {
  const size = small ? 32 : 50;

  return (
    <div className={`flex items-center justify-center ${className}`}>
      <img
        src="/logo.png"
        alt="Umika Logo"
        width={size}
        height={size}
        className="drop-shadow-lg animate-float"
      />
    </div>
  );
}

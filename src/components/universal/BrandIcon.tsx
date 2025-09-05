import React from 'react';

interface BrandIconProps {
  small?: boolean;
  className?: string;
}

export function BrandIcon({ small = false, className = '' }: BrandIconProps) {
  const size = small ? 32 : 50;

  return (
    <div className={`flex items-center justify-center ${className}`}>
      <svg
        width={size}
        height={size}
        viewBox="0 0 50 50"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        className="drop-shadow-lg"
      >
        <defs>
          <linearGradient id="nanoaGradient" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="#10b981" />
            <stop offset="100%" stopColor="#06b6d4" />
          </linearGradient>
        </defs>

        {/* Simple 4-square Nanoa logo */}
        {/* Top-left square */}
        <rect
          x="10"
          y="10"
          width="15"
          height="15"
          rx="3"
          fill="url(#nanoaGradient)"
          opacity="0.95"
        />
        {/* Top-right square */}
        <rect
          x="27"
          y="10"
          width="13"
          height="13"
          rx="3"
          fill="url(#nanoaGradient)"
          opacity="0.75"
        />
        {/* Bottom-left square */}
        <rect
          x="10"
          y="27"
          width="13"
          height="13"
          rx="3"
          fill="url(#nanoaGradient)"
          opacity="0.75"
        />
        {/* Bottom-right square */}
        <rect
          x="27"
          y="27"
          width="11"
          height="11"
          rx="3"
          stroke="url(#nanoaGradient)"
          strokeWidth="2"
          fill="none"
          opacity="0.75"
        />
      </svg>
    </div>
  );
}

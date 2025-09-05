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

        {/* Abstract squares arrangement - outline style */}
        <rect
          x="8"
          y="8"
          width="12"
          height="12"
          rx="2"
          fill="none"
          stroke="url(#nanoaGradient)"
          strokeWidth="1.5"
          opacity="0.9"
          transform="rotate(15 14 14)"
        />

        <rect
          x="25"
          y="12"
          width="16"
          height="16"
          rx="3"
          fill="none"
          stroke="url(#nanoaGradient)"
          strokeWidth="2"
          opacity="0.8"
          transform="rotate(-8 33 20)"
        />

        <rect
          x="15"
          y="28"
          width="10"
          height="10"
          rx="2"
          fill="none"
          stroke="url(#nanoaGradient)"
          strokeWidth="1.5"
          opacity="0.9"
          transform="rotate(25 20 33)"
        />

        <rect
          x="32"
          y="30"
          width="8"
          height="8"
          rx="1.5"
          fill="none"
          stroke="url(#nanoaGradient)"
          strokeWidth="1.2"
          opacity="0.7"
          transform="rotate(-20 36 34)"
        />

        <rect
          x="18"
          y="18"
          width="6"
          height="6"
          rx="1"
          fill="none"
          stroke="url(#nanoaGradient)"
          strokeWidth="1"
          opacity="0.8"
          transform="rotate(35 21 21)"
        />

        <rect
          x="35"
          y="15"
          width="4"
          height="4"
          rx="0.5"
          fill="none"
          stroke="url(#nanoaGradient)"
          strokeWidth="0.8"
          opacity="0.6"
          transform="rotate(-30 37 17)"
        />
      </svg>
    </div>
  );
}

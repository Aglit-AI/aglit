import React from 'react';

interface BrandIconProps {
  small?: boolean;
  className?: string;
}

export function BrandIcon({ small = false, className = "" }: BrandIconProps) {
  return (
    <img
      src="./aglit.png"
      width={50}
      height={50}
      alt="Brand"
      className={`rounded-[6px] shadow-sm ${className}`}
      loading="lazy"
      decoding="async"
      referrerPolicy="no-referrer"
    />
  );
}

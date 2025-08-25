import React from 'react';

interface BrandIconProps {
  small?: boolean;
  className?: string;
}

export function BrandIcon({ small = false, className = "" }: BrandIconProps) {
  const size = small ? 22 : 28;
  return (
    <img
      src="https://pbs.twimg.com/profile_images/1919488160125616128/QAZXTMEj_400x400.png"
      width={size}
      height={size}
      alt="Brand"
      className={`rounded-[6px] shadow-sm ${className}`}
      loading="lazy"
      decoding="async"
      referrerPolicy="no-referrer"
    />
  );
}

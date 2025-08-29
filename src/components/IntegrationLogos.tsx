import React from 'react';

interface LogoProps {
  className?: string;
}

export function GoogleSuiteLogo({ className = "" }: LogoProps) {
  return (
    <svg width="22" height="22" viewBox="0 0 48 48" className={`shrink-0 ${className}`}>
      <path fill="#4285F4" d="M46.5 24.5c0-1.6-.1-2.8-.4-4.1H24v8.1h12.7c-.6 3.9-2.5 7.1-5.4 9.2l8.3 6.5C44.1 39.8 46.5 32.8 46.5 24.5z"/>
      <path fill="#34A853" d="M24 48c6.5 0 12.1-2.1 16.1-5.7l-8.3-6.5c-2.2 1.5-5 2.5-7.8 2.5-6.5 0-12-4.4-13.9-10.5l-7.1 5.4C6.6 42.6 14.6 48 24 48z"/>
      <path fill="#FBBC05" d="M9.8 28.8c-1-3-1-6.2 0-9.2l-7.1-5.5C.9 17.9.9 31 .9 31s0 0 0 0c3.9 7.8 11.9 13.2 21.3 13.2 5.8 0 10.9-2 14.5-5.3l-8.3-6.5c-2.3 1.5-3.9 2.4-6.2 2.4-5.6 0-10.4-3.8-12.4-9z"/>
      <path fill="#EA4335" d="M24 9.5c3.1 0 5.9 1.1 8.1 3.1l6-6C34.9 2.3 29.7 0 24 0 14.6 0 6.6 5.4 2.7 13.2l7.1 5.5C12 12.9 17.5 9.5 24 9.5z"/>
    </svg>
  );
}

export function DatadogLogo({ className = "" }: LogoProps) {
  return (
    <svg width="22" height="22" viewBox="0 0 48 48" className={`shrink-0 ${className}`}>
      <path fill="#632CA6" d="M6 4h36v40L24 40 6 44z"/>
      <path fill="#fff" d="M30.5 14.5c-1.7-2.6-4.7-3.7-8.4-2.7-3.4.9-5.5 3-6 5.6-.5 2.6.5 5.3 3 7.3 0 0-.2 1.7-1.1 2.2-.9.6-2.3.5-2.3.5s1.7 2.6 4.9 2.3c3.2-.3 4.5-3.4 4.5-3.4s2.6.6 4.8-.2c4.1-1.4 5.3-6 2.6-9.6z"/>
    </svg>
  );
}

export function LinearLogo({ className = "" }: LogoProps) {
  return (
    <svg width="22" height="22" viewBox="0 0 48 48" className={`shrink-0 ${className}`}>
      <defs>
        <linearGradient id="lg" x1="0" y1="0" x2="48" y2="48" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#6366F1"/>
          <stop offset="1" stopColor="#8B5CF6"/>
        </linearGradient>
      </defs>
      <rect x="6" y="6" width="36" height="36" rx="10" fill="url(#lg)"/>
      <path d="M16 30c0-6.6 5.4-12 12-12" stroke="#fff" strokeWidth="4" strokeLinecap="round"/>
    </svg>
  );
}

export function MicrosoftLogo({ className = "" }: LogoProps) {
  return (
    <svg width="22" height="22" viewBox="0 0 48 48" className={`shrink-0 ${className}`}>
      <rect x="4" y="4" width="18" height="18" fill="#F25022" />
      <rect x="26" y="4" width="18" height="18" fill="#7FBA00" />
      <rect x="4" y="26" width="18" height="18" fill="#00A4EF" />
      <rect x="26" y="26" width="18" height="18" fill="#FFB900" />
    </svg>
  );
}

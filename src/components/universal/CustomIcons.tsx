import React from 'react';

interface IconProps {
  size?: number;
  className?: string;
}

// Clean, minimal Plus Icon
export function PlusIcon({ size = 16, className = '' }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
    >
      <path d="M8 3v10M3 8h10" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}

// Clean Settings Icon
export function SettingsIcon({ size = 16, className = '' }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
    >
      <circle cx="8" cy="8" r="2" stroke="currentColor" strokeWidth="1.5" fill="none" />
      <path
        d="M6.35 2.1a6 6 0 013.3 0l-.35.95a5 5 0 00-2.6 0l-.35-.95zM2.1 9.65a6 6 0 010-3.3l.95.35a5 5 0 000 2.6l-.95.35zM9.65 13.9a6 6 0 01-3.3 0l.35-.95a5 5 0 002.6 0l.35.95zM13.9 6.35a6 6 0 010 3.3l-.95-.35a5 5 0 000-2.6l.95-.35z"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
    </svg>
  );
}

// Clean Home Icon
export function HomeIcon({ size = 16, className = '' }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
    >
      <path
        d="M2 6l6-4 6 4v7a1 1 0 01-1 1H9v-4a1 1 0 00-1-1H8a1 1 0 00-1 1v4H3a1 1 0 01-1-1V6z"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinejoin="round"
        fill="none"
      />
    </svg>
  );
}

// Clean Bot/AI Icon
export function BotIcon({ size = 16, className = '' }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
    >
      <rect
        x="3"
        y="4"
        width="10"
        height="8"
        rx="2"
        stroke="currentColor"
        strokeWidth="1.5"
        fill="none"
      />
      <circle cx="6" cy="7.5" r="0.5" fill="currentColor" />
      <circle cx="10" cy="7.5" r="0.5" fill="currentColor" />
      <path
        d="M8 2v2M5 13v1M11 13v1"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
    </svg>
  );
}

// Clean Tools Icon
export function ToolsIcon({ size = 16, className = '' }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
    >
      <path
        d="M9 1v6a2 2 0 01-2 2H1M15 9v6a1 1 0 01-1 1H8a1 1 0 01-1-1V9a1 1 0 011-1h6a1 1 0 011 1z"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
        fill="none"
      />
      <circle cx="5" cy="11" r="1" stroke="currentColor" strokeWidth="1.5" fill="none" />
    </svg>
  );
}

// Clean Download Icon
export function DownloadIcon({ size = 16, className = '' }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
    >
      <path
        d="M8 2v8m0 0l3-3m-3 3L5 7"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path d="M2 13h12" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}

// Clean Message Icon
export function MessageIcon({ size = 16, className = '' }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
    >
      <path
        d="M2 3a1 1 0 011-1h10a1 1 0 011 1v7a1 1 0 01-1 1H6l-3 3V3z"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinejoin="round"
        fill="none"
      />
    </svg>
  );
}

// Aglit AI Logo - Simple 4 Squares
export function AglitIcon({ size = 16, className = '' }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
    >
      {/* Top-left square */}
      <rect x="2" y="2" width="5" height="5" rx="1" fill="currentColor" className="opacity-90" />
      {/* Top-right square */}
      <rect x="9" y="2" width="5" height="5" rx="1" fill="currentColor" className="opacity-70" />
      {/* Bottom-left square */}
      <rect x="2" y="9" width="5" height="5" rx="1" fill="currentColor" className="opacity-70" />
      {/* Bottom-right square */}
      <rect
        x="9"
        y="9"
        width="5"
        height="5"
        rx="1"
        stroke="currentColor"
        strokeWidth="1"
        fill="none"
        className="opacity-70"
      />
    </svg>
  );
}

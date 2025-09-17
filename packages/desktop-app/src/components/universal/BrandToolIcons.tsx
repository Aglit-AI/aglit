import React from 'react';

export const GmailLogo: React.FC<{ className?: string; size?: number }> = ({
  className = '',
  size = 16,
}) => (
  <svg
    className={`block ${className}`}
    width={size}
    height={size}
    viewBox="0 0 24 24"
    preserveAspectRatio="xMidYMid meet"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
  >
    <path d="M3 6.5V18a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6.5l-9 6-9-6Z" fill="#EA4335" />
    <path d="M21 6.5V6a2 2 0 0 0-2-2h-2l-5 3.5L7 4H5a2 2 0 0 0-2 2v0.5l9 6 9-6Z" fill="#FFC107" />
    <path
      d="M3 6.5 12 12.5l9-6"
      stroke="#34A853"
      strokeWidth="1.2"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

export const GoogleCalendarLogo: React.FC<{ className?: string; size?: number }> = ({
  className = '',
  size = 16,
}) => (
  <svg
    className={`block ${className}`}
    width={size}
    height={size}
    viewBox="0 0 24 24"
    preserveAspectRatio="xMidYMid meet"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
  >
    <rect x="3" y="4" width="18" height="16" rx="3" fill="#1A73E8" />
    <rect x="3" y="8" width="18" height="12" rx="3" fill="#E8F0FE" />
    <rect x="7" y="2" width="2" height="4" rx="1" fill="#1A73E8" />
    <rect x="15" y="2" width="2" height="4" rx="1" fill="#1A73E8" />
  </svg>
);

export const GoogleDriveLogo: React.FC<{ className?: string; size?: number }> = ({
  className = '',
  size = 16,
}) => (
  <svg
    className={`block ${className}`}
    width={size}
    height={size}
    viewBox="0 0 24 24"
    preserveAspectRatio="xMidYMid meet"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
  >
    <path d="M9 3l3 5-6 10L3 13 9 3Z" fill="#34A853" />
    <path d="M15 3l6 10-3 5-6-10 3-5Z" fill="#4285F4" />
    <path d="M6 18h12l-3 3H3l3-3Z" fill="#FBBC05" />
  </svg>
);

export default {
  GmailLogo,
  GoogleCalendarLogo,
  GoogleDriveLogo,
};

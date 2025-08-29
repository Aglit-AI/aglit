import React from 'react';

export const GmailLogo: React.FC<{ className?: string; size?: number }> = ({ className = '', size = 16 }) => (
  <svg className={`block ${className}`} width={size} height={size} viewBox="0 0 24 24" preserveAspectRatio="xMidYMid meet" fill="none" xmlns="http://www.w3.org/2000/svg">
    <path d="M3 6.5V18a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6.5l-9 6-9-6Z" fill="#EA4335"/>
    <path d="M21 6.5V6a2 2 0 0 0-2-2h-2l-5 3.5L7 4H5a2 2 0 0 0-2 2v0.5l9 6 9-6Z" fill="#FFC107"/>
    <path d="M3 6.5 12 12.5l9-6" stroke="#34A853" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round"/>
  </svg>
);

export const GoogleCalendarLogo: React.FC<{ className?: string; size?: number }> = ({ className = '', size = 16 }) => (
  <svg className={`block ${className}`} width={size} height={size} viewBox="0 0 24 24" preserveAspectRatio="xMidYMid meet" fill="none" xmlns="http://www.w3.org/2000/svg">
    <rect x="3" y="4" width="18" height="16" rx="3" fill="#1A73E8"/>
    <rect x="3" y="8" width="18" height="12" rx="3" fill="#E8F0FE"/>
    <rect x="7" y="2" width="2" height="4" rx="1" fill="#1A73E8"/>
    <rect x="15" y="2" width="2" height="4" rx="1" fill="#1A73E8"/>
  </svg>
);

export const GoogleDriveLogo: React.FC<{ className?: string; size?: number }> = ({ className = '', size = 16 }) => (
  <svg className={`block ${className}`} width={size} height={size} viewBox="0 0 24 24" preserveAspectRatio="xMidYMid meet" fill="none" xmlns="http://www.w3.org/2000/svg">
    <path d="M9 3l3 5-6 10L3 13 9 3Z" fill="#34A853"/>
    <path d="M15 3l6 10-3 5-6-10 3-5Z" fill="#4285F4"/>
    <path d="M6 18h12l-3 3H3l3-3Z" fill="#FBBC05"/>
  </svg>
);

export const OutlookLogo: React.FC<{ className?: string; size?: number }> = ({ className = '', size = 16 }) => (
  <svg className={`block ${className}`} width={size} height={size} viewBox="0 0 24 24" preserveAspectRatio="xMidYMid meet" fill="none" xmlns="http://www.w3.org/2000/svg">
    <rect x="4" y="5" width="12" height="14" rx="2" fill="#0A66C2"/>
    <rect x="10" y="8" width="10" height="10" rx="2" fill="#2F80ED"/>
    <circle cx="10" cy="12" r="3" fill="#fff"/>
  </svg>
);

export const OneDriveLogo: React.FC<{ className?: string; size?: number }> = ({ className = '', size = 16 }) => (
  <svg className={`block ${className}`} width={size} height={size} viewBox="0 0 24 24" preserveAspectRatio="xMidYMid meet" fill="none" xmlns="http://www.w3.org/2000/svg">
    <path d="M9 17c-.5-2.5 1.5-5 4-5 1 0 1.9.3 2.6.9A4.5 4.5 0 0 1 21 17c0 .6-.1 1.2-.3 1.7-.3.2-.6.3-1 .3H7c-.4 0-.8-.1-1.1-.3A4 4 0 0 1 9 17Z" fill="#0078D4"/>
    <path d="M6 18a4 4 0 0 1 5.3-3.8 5 5 0 0 1 9.5 2.3c0 .2 0 .4-.1.6-.3.6-.9.9-1.6.9H7.5c-.6 0-1.1 0-1.5-.2-.2 0-.4-.1-.6-.2.2-.6.3-1.2.6-1.6Z" fill="#5EA9F2"/>
  </svg>
);

export default {
  GmailLogo,
  GoogleCalendarLogo,
  GoogleDriveLogo,
  OutlookLogo,
  OneDriveLogo,
};

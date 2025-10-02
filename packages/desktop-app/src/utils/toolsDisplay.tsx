import React from 'react';
import { SiApple, SiGmail, SiGoogle, SiGooglecalendar, SiGoogledrive } from 'react-icons/si';

import { Calendar as CalendarIcon, Database, Mail, Search, Settings, Users, Wrench } from 'lucide-react';

import {
  GmailLogo,
  GoogleCalendarLogo,
  GoogleDriveLogo,
} from '../components/universal/BrandToolIcons';
import { DatadogLogo, GoogleSuiteLogo, LinearLogo } from '../components/universal/IntegrationLogos';

export function getFriendlyName(toolName: string): string {
  const n = toolName || '';
  const parts = n.split('_');
  if (n.startsWith('gmail_'))
    return `Gmail: ${parts.slice(1).join(' ')}`.replace(/\b\w/g, l => l.toUpperCase());
  if (n.startsWith('calendar_'))
    return `Google Calendar: ${parts.slice(1).join(' ')}`.replace(/\b\w/g, l => l.toUpperCase());
  if (n.startsWith('drive_'))
    return `Google Drive: ${parts.slice(1).join(' ')}`.replace(/\b\w/g, l => l.toUpperCase());
  return n.replace(/_/g, ' ').replace(/\b\w/g, l => l.toUpperCase());
}

export function getToolIcon(
  toolName: string
): React.ComponentType<{ className?: string; size?: string | number }> {
  const n = (toolName || '').toLowerCase();
  // Prefer brand marks where available
  if (n.startsWith('gmail_') || n.includes('gmail')) return SiGmail;
  if (n.startsWith('calendar_') || n.includes('calendar')) return SiGooglecalendar;
  if (n.startsWith('drive_') || n.includes('drive')) return SiGoogledrive;
  if (n.includes('email')) return Mail;
  if (n.includes('calendar')) return CalendarIcon;
  if (n.includes('drive') || n.includes('file')) return Database;
  if (n.includes('directory') || n.includes('user')) return Users;
  if (n.includes('search')) return Search;
  return Wrench;
}

export function getCompanyName(providerId: string): string {
  const id = (providerId || '').toLowerCase();
  if (!id) return 'Other';
  const map: Record<string, string> = {
    google: 'Google',
    'google workspace': 'Google Workspace',
    datadog: 'Datadog',
    linear: 'Linear',
    github: 'GitHub',
    apple: 'Apple Integrations',
    macos: 'macOS Utilities',
    system: 'System Tools & Management',
  };
  if (map[id]) {
    return map[id];
  }
  return providerId
    ? providerId.replace(/\b\w/g, char => char.toUpperCase())
    : 'Other';
}

export function getCompanyIcon(
  providerId: string
): React.ComponentType<{ className?: string; size?: string | number }> {
  const id = (providerId || '').toLowerCase();
  if (id === 'google') return SiGoogle;
  if (id === 'google workspace') return SiGoogle;
  if (id === 'datadog') return DatadogLogo;
  if (id === 'linear') return LinearLogo;
  if (id === 'apple' || id === 'macos') return SiApple;
  if (id === 'system') return Settings;
  return Wrench;
}

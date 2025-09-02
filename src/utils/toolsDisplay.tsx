import React from 'react';
import { SiGmail, SiGoogle, SiGooglecalendar, SiGoogledrive, SiMicrosoft } from 'react-icons/si';

import { Calendar as CalendarIcon, Database, Mail, Search, Users, Wrench } from 'lucide-react';

import {
  GmailLogo,
  GoogleCalendarLogo,
  GoogleDriveLogo,
  OneDriveLogo,
  OutlookLogo,
} from '../components/universal/BrandToolIcons';
import {
  DatadogLogo,
  GoogleSuiteLogo,
  LinearLogo,
  MicrosoftLogo,
} from '../components/universal/IntegrationLogos';

export function getFriendlyName(toolName: string): string {
  const n = toolName || '';
  const parts = n.split('_');
  if (n.startsWith('gmail_'))
    return `Gmail: ${parts.slice(1).join(' ')}`.replace(/\b\w/g, l => l.toUpperCase());
  if (n.startsWith('calendar_'))
    return `Google Calendar: ${parts.slice(1).join(' ')}`.replace(/\b\w/g, l => l.toUpperCase());
  if (n.startsWith('drive_'))
    return `Google Drive: ${parts.slice(1).join(' ')}`.replace(/\b\w/g, l => l.toUpperCase());
  if (n.startsWith('outlook_'))
    return `Outlook: ${parts.slice(1).join(' ')}`.replace(/\b\w/g, l => l.toUpperCase());
  if (n.startsWith('onedrive_'))
    return `OneDrive: ${parts.slice(1).join(' ')}`.replace(/\b\w/g, l => l.toUpperCase());
  return n.replace(/_/g, ' ').replace(/\b\w/g, l => l.toUpperCase());
}

export function getToolIcon(
  toolName: string
): React.ComponentType<{ className?: string; size?: number }> {
  const n = (toolName || '').toLowerCase();
  // Prefer brand marks where available
  if (n.startsWith('gmail_') || n.includes('gmail')) return SiGmail;
  if (n.startsWith('calendar_') || (n.includes('calendar') && !n.includes('outlook')))
    return SiGooglecalendar;
  if (n.startsWith('drive_') || n.includes('drive')) return SiGoogledrive;
  if (n.startsWith('outlook_')) return OutlookLogo;
  if (n.startsWith('onedrive_')) return OneDriveLogo;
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
    microsoft: 'Microsoft',
    datadog: 'Datadog',
    linear: 'Linear',
    github: 'GitHub',
  };
  return map[id] || providerId.charAt(0).toUpperCase() + providerId.slice(1);
}

export function getCompanyIcon(
  providerId: string
): React.ComponentType<{ className?: string; size?: number }> {
  const id = (providerId || '').toLowerCase();
  if (id === 'google') return SiGoogle;
  if (id === 'microsoft') return SiMicrosoft;
  if (id === 'datadog') return DatadogLogo;
  if (id === 'linear') return LinearLogo;
  return Wrench;
}

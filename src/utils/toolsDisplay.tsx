import React from 'react';
import { Wrench, Mail, Calendar as CalendarIcon, Database, Users, Search } from 'lucide-react';
import { GmailLogo, GoogleCalendarLogo, GoogleDriveLogo, OutlookLogo, OneDriveLogo } from '../components/BrandToolIcons';
import { GoogleSuiteLogo, DatadogLogo, LinearLogo, MicrosoftLogo } from '../components/IntegrationLogos';

export function getFriendlyName(toolName: string): string {
  const n = toolName || '';
  const parts = n.split('_');
  if (n.startsWith('gmail_')) return `Gmail: ${parts.slice(1).join(' ')}`.replace(/\b\w/g, l => l.toUpperCase());
  if (n.startsWith('calendar_')) return `Google Calendar: ${parts.slice(1).join(' ')}`.replace(/\b\w/g, l => l.toUpperCase());
  if (n.startsWith('drive_')) return `Google Drive: ${parts.slice(1).join(' ')}`.replace(/\b\w/g, l => l.toUpperCase());
  if (n.startsWith('outlook_')) return `Outlook: ${parts.slice(1).join(' ')}`.replace(/\b\w/g, l => l.toUpperCase());
  if (n.startsWith('onedrive_')) return `OneDrive: ${parts.slice(1).join(' ')}`.replace(/\b\w/g, l => l.toUpperCase());
  return n.replace(/_/g, ' ').replace(/\b\w/g, l => l.toUpperCase());
}

export function getToolIcon(toolName: string): React.ComponentType<any> {
  const n = (toolName || '').toLowerCase();
  // Use generic icons for Google tools instead of brand marks
  if (n.startsWith('gmail_')) return Mail;
  if (n.startsWith('calendar_')) return CalendarIcon;
  if (n.startsWith('drive_')) return Database;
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
  const map: Record<string,string> = {
    google: 'Google',
    microsoft: 'Microsoft',
    datadog: 'Datadog',
    linear: 'Linear',
    github: 'GitHub',
  };
  return map[id] || providerId.charAt(0).toUpperCase() + providerId.slice(1);
}

export function getCompanyIcon(providerId: string): React.ComponentType<any> {
  const id = (providerId || '').toLowerCase();
  // Use generic icon for Google company header
  if (id === 'google') return Search as any;
  if (id === 'microsoft') return MicrosoftLogo as any;
  if (id === 'datadog') return DatadogLogo as any;
  if (id === 'linear') return LinearLogo as any;
  return Wrench as any;
}

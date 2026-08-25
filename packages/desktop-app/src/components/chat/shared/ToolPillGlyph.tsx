import React from 'react';

import {
  Apple,
  Bug,
  CalendarClock,
  Eye,
  FilePenLine,
  Image,
  Layers,
  ListChecks,
  MessageCircle,
  Monitor,
  PanelsTopLeft,
  Settings,
  Terminal,
  Wrench,
} from 'lucide-react';

import { normalizeToolIdentifier } from '../toolIdentifiers';
import { isTaskToolName, isTodoToolName } from './toolPresentationModel';

export const resolveCoreToolPillGlyph = (
  toolName?: string | null,
  className = 'h-3.5 w-3.5 text-white',
  action?: string | null
): React.ReactNode | null => {
  if (!toolName || typeof toolName !== 'string') {
    return null;
  }

  const normalized = normalizeToolIdentifier(toolName) || toolName.trim().toLowerCase();
  const normalizedAction = action?.trim().toLowerCase();
  if (!normalized || !normalized.startsWith('p1_')) {
    return null;
  }

  if (isTodoToolName(normalized)) {
    return <ListChecks className={className} aria-hidden="true" />;
  }
  if (isTaskToolName(normalized)) {
    return <CalendarClock className={className} aria-hidden="true" />;
  }
  if (normalized.startsWith('p1_desktop_') || normalized === 'p1_desktop') {
    const platform =
      typeof navigator === 'undefined' ? '' : `${navigator.platform} ${navigator.userAgent}`;
    if (/mac|iphone|ipad/i.test(platform)) {
      return <Apple className={className} aria-hidden="true" />;
    }
    if (/win/i.test(platform)) {
      return <PanelsTopLeft className={className} aria-hidden="true" />;
    }
    return <Monitor className={className} aria-hidden="true" />;
  }
  if (normalizedAction === 'view') {
    return <Eye className={className} aria-hidden="true" />;
  }
  if (normalized === 'p1_file' || normalized.startsWith('p1_file_')) {
    return <FilePenLine className={className} aria-hidden="true" />;
  }
  // p1_custom is a gateway; prefer provider/app icon (ChatGPT, Gemini, etc.) when available.
  if (normalized === 'p1_custom' || normalized.startsWith('p1_custom_')) {
    return null;
  }
  // Browser pills should prefer resolved site favicon when available.
  // Returning null here lets callers fall back to resolveToolAppIcon().
  if (normalized.startsWith('p1_browser_') || normalized === 'p1_browser') {
    return null;
  }
  if (
    normalized.startsWith('p1_terminal_') ||
    normalized === 'p1_terminal' ||
    normalized.includes('terminal_profile') ||
    normalized.includes('container_profile')
  ) {
    return <Terminal className={className} aria-hidden="true" />;
  }
  if (normalized.startsWith('p1_photos') || normalized === 'p1_photos') {
    return null;
  }
  if (normalized.startsWith('p1_image_') || normalized === 'p1_image') {
    return <Image className={className} aria-hidden="true" />;
  }
  if (normalized.startsWith('p1_asset_') || normalized === 'p1_asset') {
    return <Layers className={className} aria-hidden="true" />;
  }
  if (normalized.includes('debug')) {
    return <Bug className={className} aria-hidden="true" />;
  }
  if (normalized.startsWith('p1_chat') || normalized === 'p1_wait') {
    return <MessageCircle className={className} aria-hidden="true" />;
  }
  if (normalized.startsWith('p1_system_') || normalized === 'p1_system') {
    return <Settings className={className} aria-hidden="true" />;
  }

  return <Wrench className={className} aria-hidden="true" />;
};

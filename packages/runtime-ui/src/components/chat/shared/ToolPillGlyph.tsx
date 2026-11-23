import React from 'react';

import {
  Bug,
  File,
  Globe,
  Hourglass,
  Image,
  Layers,
  ListChecks,
  ListTodo,
  MessageCircle,
  Monitor,
  Settings,
  Terminal,
  UserRound,
  Wrench,
} from 'lucide-react';

import { normalizeToolIdentifier } from '../toolIdentifiers';
import { PipelineIcon } from '../../shared/PipelineIcon';
import {
  DesktopPlatformIcon,
  detectLocalDesktopPlatform,
  normalizeDesktopPlatform,
} from './DesktopPlatformIcon';
import { isTaskToolName, isTodoToolName } from './toolPresentationModel';

export const resolveCoreToolPillGlyph = (
  toolName?: string | null,
  className = 'aglit-tool-glyph h-3.5 w-3.5',
  action?: string | null,
  platform?: unknown
): React.ReactNode | null => {
  if (!toolName || typeof toolName !== 'string') {
    return null;
  }

  const normalized = normalizeToolIdentifier(toolName) || toolName.trim().toLowerCase();
  const normalizedAction = action?.trim().toLowerCase();
  if (['create_goal', 'get_goal', 'update_goal'].includes(normalized) ||
      normalized === 'p1_goal' || normalized.startsWith('p1_goal_')) {
    return <ListTodo className={className} aria-hidden="true" />;
  }
  if (normalized === 'p1_pipeline' || normalized.startsWith('p1_pipeline_')) {
    return <PipelineIcon className={className} aria-hidden="true" />;
  }
  if (['exec_command', 'write_stdin', 'bash', 'shell_command', 'shell'].includes(normalized.toLowerCase())) {
    return <Terminal className={className} aria-hidden="true" />;
  }
  if (['p1_browser_use', 'p1_codex_browser'].includes(normalized)) {
    return <Globe className={className} aria-hidden="true" />;
  }
  if (!normalized || !normalized.startsWith('p1_')) {
    return null;
  }

  if (isTodoToolName(normalized)) {
    return <ListChecks className={className} aria-hidden="true" />;
  }
  if (isTaskToolName(normalized)) {
    return <ListTodo className={className} aria-hidden="true" />;
  }
  if (
    normalized === 'p1_wait' ||
    normalized === 'p1_system_wait' ||
    (normalized === 'p1_system' && normalizedAction === 'wait')
  ) {
    return <Hourglass className={className} aria-hidden="true" />;
  }
  if (normalized === 'p1_employee' || normalized.startsWith('p1_employee_')) {
    return <UserRound className={className} aria-hidden="true" />;
  }
  if (normalized.startsWith('p1_desktop_') || normalized === 'p1_desktop') {
    const resolvedPlatform = normalizeDesktopPlatform(platform);
    const targetPlatform =
      resolvedPlatform === 'other' ? detectLocalDesktopPlatform() : resolvedPlatform;
    if (targetPlatform !== 'other') {
      return <DesktopPlatformIcon platform={targetPlatform} className={className} />;
    }
    return <Monitor className={className} aria-hidden="true" />;
  }
  if (normalized === 'p1_file' || normalized.startsWith('p1_file_')) {
    return <File className={className} aria-hidden="true" />;
  }
  // p1_custom is a gateway; prefer provider/app icon (ChatGPT, Gemini, etc.) when available.
  if (normalized === 'p1_custom' || normalized.startsWith('p1_custom_')) {
    return null;
  }
  // Browser application images take precedence; use a browser glyph if an image fails.
  if (normalized.startsWith('p1_browser_') || normalized === 'p1_browser') {
    return <Globe className={className} aria-hidden="true" />;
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
  if (normalized.startsWith('p1_chat')) {
    return <MessageCircle className={className} aria-hidden="true" />;
  }
  if (normalized.startsWith('p1_system_') || normalized === 'p1_system') {
    return <Settings className={className} aria-hidden="true" />;
  }

  return <Wrench className={className} aria-hidden="true" />;
};

/**
 * A card wrapper for security settings sections.
 * Adapts design between dark theme (agent preview) and light/dark theme (profile pages).
 */
import type { ReactNode } from 'react';
import { sanitizeDisplayText } from '../../utils/sanitize';

export interface SecuritySectionCardProps {
  /** Card title */
  title: string;
  /** Card description */
  description?: string;
  /** Card content */
  children: ReactNode;
  /** Icon to display next to title */
  icon?: ReactNode;
  /** Theme variant - 'preview' for agent store/import, 'settings' for profile pages */
  variant?: 'preview' | 'settings';
  /** Additional CSS class names */
  className?: string;
}

export function SecuritySectionCard({
  title,
  description,
  children,
  icon,
  variant = 'preview',
  className = '',
}: SecuritySectionCardProps) {
  // Sanitize user-controlled content for XSS prevention
  const safeTitle = sanitizeDisplayText(title, 128);
  const safeDescription = sanitizeDisplayText(description, 500);

  if (variant === 'preview') {
    // Dark theme style for agent preview (store/import dialogs)
    return (
      <div className={`rounded-lg border border-slate-700/50 bg-slate-800/30 p-4 ${className}`}>
        <div className="flex items-center gap-2 mb-2">
          {icon}
          <span className="text-sm font-medium text-white">{safeTitle}</span>
        </div>
        {safeDescription && (
          <p className="text-xs text-blue-200/60 mb-3">{safeDescription}</p>
        )}
        {children}
      </div>
    );
  }

  // Light/dark theme style for profile settings pages
  return (
    <div className={`rounded-2xl border border-neutral-200/70 bg-white/80 p-5 shadow-sm dark:border-slate-700/70 dark:bg-slate-900/70 ${className}`}>
      <div className="flex items-center gap-2 mb-2">
        {icon}
        <span className="text-sm font-medium text-neutral-800 dark:text-white">{safeTitle}</span>
      </div>
      {safeDescription && (
        <p className="text-xs text-neutral-500 dark:text-neutral-400 mb-3">{safeDescription}</p>
      )}
      {children}
    </div>
  );
}

export default SecuritySectionCard;

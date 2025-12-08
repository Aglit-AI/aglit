/**
 * Desktop App security settings card component.
 * Displays and optionally allows editing of allowed app IDs.
 */
import { useMemo } from 'react';
import { Monitor, Shield } from 'lucide-react';
import { SecuritySectionCard } from './SecuritySectionCard';
import { StringListEditor } from './StringListEditor';
import { getAppDisplay } from '../../utils/tool-utils';
import { sanitizeDisplayText } from '../../utils/sanitize';

/** Well-known app IDs with friendly labels and emojis */
const WELL_KNOWN_APPS: Record<string, { label: string; emoji: string }> = {
  '*': { label: 'All Apps', emoji: '🌐' },
  browser: { label: 'Browser (Playwright)', emoji: '🌐' },
  desktop: { label: 'Raw Desktop', emoji: '🖥️' },
  'com.apple.Safari': { label: 'Safari', emoji: '🧭' },
  'com.google.Chrome': { label: 'Chrome', emoji: '🔵' },
  'com.apple.finder': { label: 'Finder', emoji: '📁' },
  'com.apple.Terminal': { label: 'Terminal', emoji: '⬛' },
  'com.microsoft.VSCode': { label: 'VS Code', emoji: '💻' },
};

const formatAppIdForDisplay = (appId: string): string => {
  const known = WELL_KNOWN_APPS[appId];
  if (known) {
    return `${known.emoji} ${known.label}`;
  }
  return appId;
};

export interface DesktopAppSecurityCardProps {
  /** Profile name (optional, for display) */
  name?: string;
  /** Profile description */
  description?: string;
  /** List of allowed app IDs */
  allowedAppIds?: string[];
  /** Callback when app IDs change (enables edit mode) */
  onAppIdsChange?: (appIds: string[]) => void;
  /** Whether editing is disabled */
  disabled?: boolean;
  /** Tooltip shown when disabled */
  disabledTooltip?: string;
  /** Theme variant */
  variant?: 'preview' | 'settings';
  /** Whether to show "Desktop App Profile:" prefix in title (default: true) */
  showProfileTypePrefix?: boolean;
  /** Validation errors for each app ID (parallel array) */
  errors?: (string | undefined)[];
  /** Custom placeholder for input fields */
  placeholder?: string;
  /** Custom placeholder for add input */
  addPlaceholder?: string;
  /** Custom label for add button */
  addButtonLabel?: string;
  /** Custom help text */
  helpText?: string;
  /** Additional CSS class names */
  className?: string;
}

// Chrome icon component for app display
function ChromeIcon({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="currentColor">
      <path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm0 18c-4.42 0-8-3.58-8-8s3.58-8 8-8 8 3.58 8 8-3.58 8-8 8z"/>
      <circle cx="12" cy="12" r="4"/>
    </svg>
  );
}

export function DesktopAppSecurityCard({
  name,
  description,
  allowedAppIds = [],
  onAppIdsChange,
  disabled = false,
  disabledTooltip,
  variant = 'preview',
  showProfileTypePrefix = true,
  errors,
  placeholder = 'com.apple.Safari',
  addPlaceholder = 'browser, com.apple.Safari, * (for all)',
  addButtonLabel = 'Add app',
  helpText = 'Use "browser" for Playwright, "desktop" for raw desktop access, "*" for all apps, or bundle IDs like "com.apple.Safari".',
  className = '',
}: DesktopAppSecurityCardProps) {
  const isReadOnly = !onAppIdsChange;

  // Sanitize user-controlled content for XSS prevention
  const safeName = sanitizeDisplayText(name, 128);
  const safeDescription = sanitizeDisplayText(description, 500);
  const safeAppIds = allowedAppIds.map(id => sanitizeDisplayText(id, 256));

  const isFullAccess = safeAppIds.includes('*');
  const hasRestrictions = safeAppIds.length > 0;

  const statusText = useMemo(() => {
    if (isFullAccess) {
      return 'Full access to all macOS applications and desktop';
    }
    if (!hasRestrictions) {
      return 'No apps allowed (profile is restrictive)';
    }
    return `Restricted to ${safeAppIds.length} app${safeAppIds.length === 1 ? '' : 's'}`;
  }, [safeAppIds.length, hasRestrictions, isFullAccess]);

  const icon = (
    <Monitor className={`h-5 w-5 ${
      variant === 'preview' ? 'text-purple-400' : 'text-purple-500'
    }`} />
  );

  // Build title based on whether to show profile type prefix
  const title = (() => {
    if (showProfileTypePrefix) {
      return safeName ? `Desktop App Profile: ${safeName}` : 'Desktop App Profile';
    }
    return safeName || 'Allowed Apps';
  })();

  // Preview variant - read-only display
  if (variant === 'preview') {
    return (
      <SecuritySectionCard
        title={title}
        description={safeDescription}
        icon={icon}
        variant="preview"
        className={className}
      >
        <div>
          {hasRestrictions ? (
            <div className="flex flex-wrap gap-1.5">
              {safeAppIds.map((appId, idx) => {
                const { name: displayName, iconType } = getAppDisplay(appId);
                return (
                  <span
                    key={idx}
                    className="inline-flex items-center gap-1.5 px-2 py-1 rounded bg-slate-700/50 text-xs text-blue-200/70"
                  >
                    {iconType === 'chrome' && <ChromeIcon className="h-3.5 w-3.5 text-blue-400" />}
                    <span className={iconType ? '' : 'font-mono'}>{displayName}</span>
                  </span>
                );
              })}
            </div>
          ) : (
            <span className="px-2 py-1 rounded bg-yellow-500/20 border border-yellow-400/30 text-xs text-yellow-200/80">
              Has access to all desktop applications (no restrictions)
            </span>
          )}
        </div>
      </SecuritySectionCard>
    );
  }

  // Settings variant - editable
  return (
    <div className={`space-y-4 ${className}`}>
      <div className="flex items-center gap-2 text-sm text-neutral-600 dark:text-neutral-300">
        <Shield size={16} />
        <span>{statusText}</span>
      </div>

      {isFullAccess && (
        <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3">
          <p className="text-sm text-emerald-700 dark:text-emerald-300">
            <strong>Full Access</strong> — This profile allows agents to interact with any macOS
            application and the raw desktop. Remove the "*" entry to restrict access.
          </p>
        </div>
      )}

      <StringListEditor
        values={allowedAppIds}
        onChange={onAppIdsChange}
        placeholder={placeholder}
        addPlaceholder={addPlaceholder}
        addButtonLabel={addButtonLabel}
        helpText={helpText}
        errors={errors}
        readOnly={isReadOnly}
        disabled={disabled}
        disabledTooltip={disabledTooltip}
        variant="settings"
        formatValue={formatAppIdForDisplay}
      />
    </div>
  );
}

export default DesktopAppSecurityCard;

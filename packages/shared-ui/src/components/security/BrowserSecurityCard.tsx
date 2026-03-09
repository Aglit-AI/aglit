/**
 * Browser security settings card component.
 * Displays and optionally allows editing of allowed origins for browser profiles.
 */
import { useEffect, useMemo, useState } from 'react';

import { Globe, Shield } from 'lucide-react';

import { sanitizeDisplayText } from '../../utils/sanitize';
import { SecuritySectionCard } from './SecuritySectionCard';
import { StringListEditor } from './StringListEditor';

export interface BrowserSecurityCardProps {
  /** Profile name (optional, for display) */
  name?: string;
  /** Profile description */
  description?: string;
  /** List of allowed origins */
  allowedOrigins?: string[];
  /** Callback when origins change (enables edit mode) */
  onOriginsChange?: (origins: string[]) => void;
  /** Whether editing is disabled */
  disabled?: boolean;
  /** Tooltip shown when disabled */
  disabledTooltip?: string;
  /** Theme variant */
  variant?: 'preview' | 'settings';
  /** Whether to show "Browser Profile:" prefix in title (default: true) */
  showProfileTypePrefix?: boolean;
  /** Validation errors for each origin (parallel array) */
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

export function BrowserSecurityCard({
  name,
  description,
  allowedOrigins,
  onOriginsChange,
  disabled = false,
  disabledTooltip,
  variant = 'preview',
  showProfileTypePrefix = true,
  errors,
  placeholder = 'https://example.com/*',
  addPlaceholder = 'https://app.company.com/*',
  addButtonLabel = 'Add',
  helpText = 'Add origin patterns to restrict which websites this profile can access. Leave empty for unrestricted access.',
  className = '',
}: BrowserSecurityCardProps) {
  const isReadOnly = !onOriginsChange;
  const hasOriginData = Array.isArray(allowedOrigins);
  const normalizedOrigins = hasOriginData ? allowedOrigins : [];

  // Sanitize user-controlled content for XSS prevention
  const safeName = sanitizeDisplayText(name, 128);
  const safeDescription = sanitizeDisplayText(description, 500);
  const safeOrigins = normalizedOrigins.map(o => sanitizeDisplayText(o, 256));

  const hasRestrictions = safeOrigins.length > 0;

  const statusText = useMemo(() => {
    if (!hasOriginData) {
      return 'Website restrictions unavailable';
    }
    if (!hasRestrictions) {
      return 'No website restrictions configured';
    }
    return `Restricted to ${safeOrigins.length} origin${safeOrigins.length === 1 ? '' : 's'}`;
  }, [safeOrigins.length, hasOriginData, hasRestrictions]);

  const icon = (
    <Globe className={`h-5 w-5 ${variant === 'preview' ? 'text-blue-400' : 'text-sky-500'}`} />
  );

  // Build title based on whether to show profile type prefix
  const title = useMemo(() => {
    if (showProfileTypePrefix) {
      return safeName ? `Browser Profile: ${safeName}` : 'Browser Profile';
    }
    return safeName || 'Allowed Origins';
  }, [safeName, showProfileTypePrefix]);

  const ORIGINS_PAGE_SIZE = 5;
  const [originPage, setOriginPage] = useState(0);
  const totalOriginPages = Math.max(1, Math.ceil(safeOrigins.length / ORIGINS_PAGE_SIZE));

  useEffect(() => {
    setOriginPage(prev => {
      const maxPage = Math.max(0, totalOriginPages - 1);
      return Math.min(prev, maxPage);
    });
  }, [totalOriginPages]);

  const originStartIndex = originPage * ORIGINS_PAGE_SIZE;
  const originEndIndex = Math.min(originStartIndex + ORIGINS_PAGE_SIZE, safeOrigins.length);
  const paginatedOrigins = safeOrigins.slice(originStartIndex, originEndIndex);
  const showOriginPagination = safeOrigins.length > ORIGINS_PAGE_SIZE;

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
          <span className="text-xs text-blue-300/60 block mb-2">Allowed Origins:</span>
          {hasRestrictions ? (
            <>
              <div className="flex flex-wrap gap-1.5">
                {paginatedOrigins.map((origin, idx) => (
                  <span
                    key={`${origin}-${idx}`}
                    className="break-all px-2 py-1 rounded bg-slate-700/50 text-xs text-blue-200/70 font-mono"
                  >
                    {origin}
                  </span>
                ))}
              </div>
              {showOriginPagination && (
                <div className="mt-3 flex flex-wrap items-center justify-between gap-3 text-[11px] text-slate-400">
                  <span>
                    Showing {originStartIndex + 1}-{originEndIndex} of {safeOrigins.length}
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      className="rounded border border-slate-700/70 px-2 py-0.5 text-[11px] text-slate-200 hover:border-slate-500 disabled:opacity-40 disabled:hover:border-slate-700"
                      onClick={() => setOriginPage(prev => Math.max(0, prev - 1))}
                      disabled={originPage === 0}
                    >
                      Previous
                    </button>
                    <span className="text-slate-500">
                      Page {originPage + 1} / {totalOriginPages}
                    </span>
                    <button
                      type="button"
                      className="rounded border border-slate-700/70 px-2 py-0.5 text-[11px] text-slate-200 hover:border-slate-500 disabled:opacity-40 disabled:hover:border-slate-700"
                      onClick={() =>
                        setOriginPage(prev => Math.min(prev + 1, totalOriginPages - 1))
                      }
                      disabled={originPage >= totalOriginPages - 1}
                    >
                      Next
                    </button>
                  </div>
                </div>
              )}
            </>
          ) : hasOriginData ? (
            <span className="px-2 py-1 rounded bg-yellow-500/20 border border-yellow-400/30 text-xs text-yellow-200/80">
              No website restrictions configured (full internet access)
            </span>
          ) : (
            <span className="px-2 py-1 rounded bg-slate-700/40 border border-slate-600/60 text-xs text-slate-300">
              Website restrictions unavailable for this session
            </span>
          )}
        </div>
      </SecuritySectionCard>
    );
  }

  // Settings variant (editable)
  return (
    <div className={`space-y-4 ${className}`}>
      <div className="flex items-center gap-2 text-[13px] text-neutral-600 dark:text-neutral-300">
        <Shield size={16} />
        <span>{statusText}</span>
      </div>

      <StringListEditor
        values={normalizedOrigins}
        onChange={onOriginsChange}
        placeholder={placeholder}
        addPlaceholder={addPlaceholder}
        addButtonLabel={addButtonLabel}
        helpText={helpText}
        errors={errors}
        readOnly={isReadOnly}
        disabled={disabled}
        disabledTooltip={disabledTooltip}
        variant="settings"
        pageSize={10}
      />
    </div>
  );
}

export default BrowserSecurityCard;

/**
 * A reusable component for editing a list of strings (origins, commands, directories, app IDs).
 * This is a controlled component - the parent manages all state.
 * Supports both read-only and editable modes with consistent styling.
 */
import { useEffect, useMemo, useRef, useState } from 'react';

import { HelpCircle, Plus, X } from 'lucide-react';

export interface StringListEditorProps {
  /** Current list of values (controlled) */
  values: string[];
  /** Callback when values change */
  onChange?: (values: string[]) => void;
  /** Placeholder text for existing input fields */
  placeholder?: string;
  /** Placeholder text for "add new" input */
  addPlaceholder?: string;
  /** Help text below the add input */
  helpText?: string;
  /** Label for the "Add" button */
  addButtonLabel?: string;
  /** Whether the component is in read-only mode (just displays tags) */
  readOnly?: boolean;
  /** Whether editing is disabled (grayed out inputs) */
  disabled?: boolean;
  /** Tooltip shown when disabled */
  disabledTooltip?: string;
  /** Theme variant - 'preview' for dark theme, 'settings' for light/dark adaptive */
  variant?: 'preview' | 'settings';
  /** Function to get tooltip for a value (e.g., directory placeholders) */
  getValueTooltip?: (value: string) => string | null | undefined;
  /** Function to format display of a value (for read-only tags and edit field labels) */
  formatValue?: (value: string) => string;
  /** Color variant for read-only tags */
  tagColor?: 'default' | 'green' | 'yellow' | 'purple';
  /** Section label (optional) */
  label?: string;
  /** Validation errors for each value (parallel array to values) */
  errors?: (string | undefined)[];
  /** Render long lists in smaller pages when set */
  pageSize?: number;
  /** Additional CSS class names */
  className?: string;
}

export function StringListEditor({
  values,
  onChange,
  placeholder = 'Enter value',
  addPlaceholder = 'Add new value',
  helpText,
  addButtonLabel = 'Add',
  readOnly = false,
  disabled = false,
  disabledTooltip,
  variant = 'settings',
  getValueTooltip,
  formatValue,
  tagColor = 'default',
  label,
  errors,
  pageSize,
  className = '',
}: StringListEditorProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [pendingInput, setPendingInput] = useState('');
  const [page, setPage] = useState(0);

  const effectivePageSize =
    typeof pageSize === 'number' && Number.isFinite(pageSize) && pageSize > 0
      ? Math.floor(pageSize)
      : 0;
  const totalPages =
    effectivePageSize > 0 ? Math.max(1, Math.ceil(values.length / effectivePageSize)) : 1;

  useEffect(() => {
    setPage(prev => Math.min(prev, Math.max(0, totalPages - 1)));
  }, [totalPages]);

  const pageStart = effectivePageSize > 0 ? page * effectivePageSize : 0;
  const pageEnd =
    effectivePageSize > 0 ? Math.min(pageStart + effectivePageSize, values.length) : values.length;
  const paginatedEntries = useMemo(
    () =>
      (effectivePageSize > 0 ? values.slice(pageStart, pageEnd) : values).map((value, index) => ({
        value,
        index: pageStart + index,
      })),
    [effectivePageSize, pageEnd, pageStart, values]
  );
  const paginatedErrors = useMemo(
    () => (effectivePageSize > 0 ? (errors ?? []).slice(pageStart, pageEnd) : (errors ?? [])),
    [effectivePageSize, errors, pageEnd, pageStart]
  );
  const showPagination = effectivePageSize > 0 && values.length > effectivePageSize;

  const removeValue = (index: number) => {
    if (readOnly || disabled || !onChange) return;
    onChange(values.filter((_, i) => i !== index));
  };

  const updateValue = (index: number, newValue: string) => {
    if (readOnly || disabled || !onChange) return;
    onChange(values.map((v, i) => (i === index ? newValue : v)));
  };

  const addPendingValues = () => {
    if (readOnly || disabled || !onChange) return;

    const candidates = pendingInput
      .split(/[\n,]+/)
      .map(v => v.trim())
      .filter(Boolean);

    if (!candidates.length) return;

    const existing = new Set(values.map(v => v.trim().toLowerCase()));
    const newValues = [...values];

    candidates.forEach(candidate => {
      const normalized = candidate.toLowerCase();
      if (!existing.has(normalized)) {
        newValues.push(candidate);
        existing.add(normalized);
      }
    });

    onChange(newValues);
    setPendingInput('');
    inputRef.current?.focus();
  };

  // Get tag styles based on variant and color
  const getTagStyles = () => {
    if (variant === 'preview') {
      switch (tagColor) {
        case 'green':
          return 'bg-slate-700/50 text-green-200/70';
        case 'yellow':
          return 'bg-slate-700/50 text-yellow-200/70';
        case 'purple':
          return 'bg-slate-700/50 text-purple-200/70';
        default:
          return 'bg-slate-700/50 text-blue-200/70';
      }
    }
    // Settings variant
    switch (tagColor) {
      case 'green':
        return 'bg-neutral-100 dark:bg-slate-800 text-green-700 dark:text-green-400';
      case 'yellow':
        return 'bg-neutral-100 dark:bg-slate-800 text-amber-700 dark:text-amber-400';
      case 'purple':
        return 'bg-neutral-100 dark:bg-slate-800 text-purple-700 dark:text-purple-400';
      default:
        return 'bg-neutral-100 dark:bg-slate-800 text-neutral-700 dark:text-neutral-300';
    }
  };

  const tagStyles = getTagStyles();
  const paginationClassName =
    variant === 'preview' ? 'text-slate-400' : 'text-neutral-500 dark:text-neutral-400';
  const paginationButtonClassName =
    variant === 'preview'
      ? 'border-slate-700/70 text-slate-200 hover:border-slate-500'
      : 'border-neutral-300 dark:border-slate-700/70 text-neutral-700 dark:text-slate-200 hover:border-neutral-400 dark:hover:border-slate-500';

  // Read-only mode - just display tags
  if (readOnly) {
    return (
      <div className={className}>
        {label && (
          <span
            className={`text-xs block mb-1 ${
              variant === 'preview'
                ? 'text-blue-300/60'
                : 'text-neutral-500 dark:text-neutral-400 font-medium uppercase tracking-wide'
            }`}
          >
            {label}
          </span>
        )}
        {values.length > 0 ? (
          <>
            <div className="flex flex-wrap gap-1.5">
              {paginatedEntries.map(({ value, index }) => {
                const tooltip = getValueTooltip?.(value);
                const displayText = formatValue?.(value) ?? value;
                return (
                  <span
                    key={index}
                    className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-xs font-mono group ${tagStyles}`}
                  >
                    {displayText}
                    {tooltip && (
                      <span className="relative">
                        <HelpCircle
                          className={`h-3 w-3 cursor-help ${
                            variant === 'preview'
                              ? 'text-blue-400/60 hover:text-blue-300'
                              : 'text-neutral-400 dark:text-neutral-500'
                          }`}
                        />
                        <span
                          className={`absolute bottom-full left-1/2 -translate-x-1/2 mb-2 px-3 py-2 rounded text-[11px] opacity-0 pointer-events-none group-hover:opacity-100 transition-opacity z-50 w-[280px] leading-relaxed shadow-lg ${
                            variant === 'preview'
                              ? 'bg-slate-900 border border-slate-700 text-blue-200/80'
                              : 'bg-neutral-900 dark:bg-neutral-100 text-white dark:text-neutral-900'
                          }`}
                        >
                          {tooltip}
                        </span>
                      </span>
                    )}
                  </span>
                );
              })}
            </div>
            {showPagination ? (
              <div
                className={`mt-3 flex flex-wrap items-center justify-between gap-3 text-[11px] ${paginationClassName}`}
              >
                <span>
                  Showing {pageStart + 1}-{pageEnd} of {values.length}
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    className={`rounded border px-2 py-0.5 disabled:opacity-40 ${paginationButtonClassName}`}
                    onClick={() => setPage(prev => Math.max(0, prev - 1))}
                    disabled={page === 0}
                  >
                    Previous
                  </button>
                  <span>
                    Page {page + 1} / {totalPages}
                  </span>
                  <button
                    type="button"
                    className={`rounded border px-2 py-0.5 disabled:opacity-40 ${paginationButtonClassName}`}
                    onClick={() => setPage(prev => Math.min(prev + 1, totalPages - 1))}
                    disabled={page >= totalPages - 1}
                  >
                    Next
                  </button>
                </div>
              </div>
            ) : null}
          </>
        ) : (
          <span
            className={`px-2 py-1 rounded text-xs ${
              variant === 'preview'
                ? 'bg-yellow-500/20 border border-yellow-400/30 text-yellow-200/80'
                : 'bg-amber-100 dark:bg-amber-900/30 border border-amber-300 dark:border-amber-500/50 text-amber-700 dark:text-amber-300'
            }`}
          >
            No restrictions configured
          </span>
        )}
      </div>
    );
  }

  // Editable mode
  return (
    <div className={`space-y-2 ${className}`}>
      {label && (
        <label
          className={`block text-xs font-medium uppercase tracking-wide ${
            variant === 'preview' ? 'text-blue-300/60' : 'text-neutral-500 dark:text-neutral-400'
          }`}
        >
          {label}
        </label>
      )}

      {values.length === 0 && (
        <p
          className={`text-xs ${
            variant === 'preview' ? 'text-blue-200/50' : 'text-neutral-500 dark:text-neutral-400'
          }`}
        >
          No values defined. Add one or more to configure restrictions.
        </p>
      )}

      <div className="space-y-2">
        {paginatedEntries.map(({ value, index }) => {
          const displayLabel = formatValue?.(value);
          return (
            <div key={`${value}-${index}`} className="flex items-center gap-2">
              <input
                value={value}
                onChange={event => updateValue(index, event.target.value)}
                className={`flex-1 rounded-lg border px-3 py-2 text-[13px] disabled:cursor-not-allowed disabled:opacity-60 ${
                  variant === 'preview'
                    ? 'border-slate-600 bg-slate-800/50 text-white placeholder-slate-500'
                    : 'border-neutral-300 dark:border-slate-700/60 bg-white dark:bg-slate-950/80 text-neutral-900 dark:text-slate-100'
                }`}
                placeholder={placeholder}
                disabled={disabled}
                title={disabled ? disabledTooltip : undefined}
              />
              {displayLabel && displayLabel !== value && (
                <span
                  className={`text-xs min-w-[100px] ${
                    variant === 'preview'
                      ? 'text-blue-200/50'
                      : 'text-neutral-500 dark:text-neutral-400'
                  }`}
                >
                  {displayLabel}
                </span>
              )}
              <button
                type="button"
                onClick={() => removeValue(index)}
                disabled={disabled}
                className={`inline-flex items-center justify-center rounded-lg border px-2 py-2 disabled:opacity-50 disabled:cursor-not-allowed ${
                  variant === 'preview'
                    ? 'border-slate-600 text-slate-400 hover:text-red-400'
                    : 'border-neutral-300 dark:border-slate-600 text-neutral-500 hover:text-red-500'
                }`}
                title={disabled ? disabledTooltip : 'Remove'}
              >
                <X size={14} />
              </button>
            </div>
          );
        })}
      </div>

      {/* Validation errors */}
      {paginatedErrors.length > 0 && paginatedErrors.some(Boolean) && (
        <ul className="space-y-1 text-xs text-red-500">
          {paginatedErrors.map((error, index) =>
            error ? <li key={pageStart + index}>{error}</li> : null
          )}
        </ul>
      )}

      {showPagination ? (
        <div
          className={`flex flex-wrap items-center justify-between gap-3 text-[11px] ${paginationClassName}`}
        >
          <span>
            Showing {pageStart + 1}-{pageEnd} of {values.length}
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              className={`rounded border px-2 py-0.5 disabled:opacity-40 ${paginationButtonClassName}`}
              onClick={() => setPage(prev => Math.max(0, prev - 1))}
              disabled={page === 0}
            >
              Previous
            </button>
            <span>
              Page {page + 1} / {totalPages}
            </span>
            <button
              type="button"
              className={`rounded border px-2 py-0.5 disabled:opacity-40 ${paginationButtonClassName}`}
              onClick={() => setPage(prev => Math.min(prev + 1, totalPages - 1))}
              disabled={page >= totalPages - 1}
            >
              Next
            </button>
          </div>
        </div>
      ) : null}

      <div className="space-y-2">
        <div className="flex items-center gap-2">
          <input
            ref={inputRef}
            value={pendingInput}
            onChange={event => setPendingInput(event.target.value)}
            onKeyDown={event => {
              if (event.key === 'Enter') {
                event.preventDefault();
                addPendingValues();
              }
            }}
            className={`flex-1 rounded-lg border px-3 py-2 text-[13px] disabled:cursor-not-allowed disabled:opacity-60 ${
              variant === 'preview'
                ? 'border-slate-600 bg-slate-800/50 text-white placeholder-slate-500'
                : 'border-neutral-300 dark:border-slate-700/60 bg-white dark:bg-slate-950/80 text-neutral-900 dark:text-slate-100'
            }`}
            placeholder={addPlaceholder}
            disabled={disabled}
            title={disabled ? disabledTooltip : undefined}
          />
        </div>
        {helpText && (
          <p
            className={`text-xs ${
              variant === 'preview' ? 'text-blue-200/50' : 'text-neutral-500 dark:text-neutral-400'
            }`}
          >
            {helpText}
          </p>
        )}
      </div>

      <div className="flex items-center justify-end">
        <button
          type="button"
          onClick={addPendingValues}
          disabled={!pendingInput.trim() || disabled}
          className={`inline-flex items-center gap-2 rounded-xl border px-3 py-1.5 text-[13px] font-medium disabled:opacity-50 disabled:cursor-not-allowed ${
            variant === 'preview'
              ? 'border-slate-600 text-slate-300 hover:bg-slate-700'
              : 'border-neutral-300 dark:border-slate-600 text-neutral-600 dark:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-slate-700'
          }`}
          title={disabled ? disabledTooltip : undefined}
        >
          <Plus size={14} /> {addButtonLabel}
        </button>
      </div>
    </div>
  );
}

export default StringListEditor;

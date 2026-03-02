import { useTypedTranslation } from '@/i18n';

import React from 'react';

import type { AvatarTraitItem } from '@aglit-ai/types';
import { Plus, X } from 'lucide-react';

export type AvatarTraitSource = NonNullable<AvatarTraitItem['source']>;

interface AvatarTraitsSectionProps {
  title: string;
  description?: string;
  items: AvatarTraitItem[];
  systemDefaults: readonly string[];
  onChange: (items: AvatarTraitItem[]) => void;
  disabled?: boolean;
  pageSize?: number;
  addPlaceholder?: string;
  addLabel?: string;
  emptyMessage?: string;
}

export function AvatarTraitsSection({
  title,
  description,
  items,
  systemDefaults,
  onChange,
  disabled = false,
  pageSize = 6,
  addPlaceholder,
  addLabel,
  emptyMessage,
}: AvatarTraitsSectionProps) {
  const { t } = useTypedTranslation();
  const [page, setPage] = React.useState(1);
  const [newTrait, setNewTrait] = React.useState('');
  const resolvedAddPlaceholder = addPlaceholder ?? t('common.action.add');
  const resolvedAddLabel = addLabel ?? t('common.action.add');
  const resolvedEmptyMessage = emptyMessage ?? t('common.empty.noItems');

  const systemLookup = React.useMemo(
    () => new Set(systemDefaults.map(name => name.toLowerCase())),
    [systemDefaults]
  );

  const totalItems = items.length;
  const totalPages = Math.max(1, Math.ceil(totalItems / pageSize));
  const startIndex = (page - 1) * pageSize;
  const endIndex = startIndex + pageSize;
  const paginatedItems = items.slice(startIndex, endIndex);

  React.useEffect(() => {
    if (page > totalPages) {
      setPage(totalPages);
    }
  }, [page, totalPages]);

  const resolveSource = React.useCallback(
    (item: AvatarTraitItem): AvatarTraitSource => {
      if (item.source === 'system' || item.source === 'custom') {
        return item.source;
      }
      return systemLookup.has(item.name.toLowerCase()) ? 'system' : 'custom';
    },
    [systemLookup]
  );

  const handleToggle = (index: number) => {
    if (disabled) {
      return;
    }
    const globalIndex = startIndex + index;
    const nextItems = [...items];
    const target = nextItems[globalIndex];
    if (!target) {
      return;
    }
    const isEnabled = target.enabled ?? true;
    nextItems[globalIndex] = {
      ...target,
      enabled: !isEnabled,
      source: resolveSource(target),
    };
    onChange(nextItems);
  };

  const handleRemove = (index: number) => {
    if (disabled) {
      return;
    }
    const globalIndex = startIndex + index;
    const target = items[globalIndex];
    if (!target || resolveSource(target) !== 'custom') {
      return;
    }
    const nextItems = items.filter((_, i) => i !== globalIndex);
    onChange(nextItems);
  };

  const handleAdd = () => {
    if (disabled) {
      return;
    }
    const trimmed = newTrait.trim();
    if (!trimmed) {
      return;
    }
    const key = trimmed.toLowerCase();
    const existingNames = new Set(items.map(item => item.name.toLowerCase()));

    if (systemLookup.has(key)) {
      const existingIndex = items.findIndex(item => item.name.toLowerCase() === key);
      if (existingIndex >= 0) {
        const nextItems = [...items];
        nextItems[existingIndex] = {
          ...nextItems[existingIndex],
          enabled: true,
          source: 'system',
        };
        onChange(nextItems);
      }
      setNewTrait('');
      return;
    }

    if (existingNames.has(key)) {
      setNewTrait('');
      return;
    }

    onChange([
      ...items,
      {
        name: trimmed,
        enabled: true,
        source: 'custom',
      },
    ]);
    setNewTrait('');
  };

  return (
    <div className="space-y-3">
      <div>
        <h4 className="text-sm font-semibold text-slate-100">{title}</h4>
        {description && <p className="text-xs text-slate-400">{description}</p>}
      </div>

      {totalItems === 0 ? (
        <p className="text-xs text-slate-400">{resolvedEmptyMessage}</p>
      ) : (
        <div className="space-y-3">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>
              <span className="font-medium text-slate-200">
                {Math.min(startIndex + 1, totalItems)} - {Math.min(endIndex, totalItems)}
              </span>
              {' / '}
              <span className="font-medium text-slate-200">{totalItems}</span>
            </span>
            {totalPages > 1 && (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={page === 1}
                  onClick={() => setPage(prev => Math.max(1, prev - 1))}
                  className="rounded-lg border border-slate-700/60 px-2 py-1 text-xs text-slate-200 disabled:opacity-40 disabled:cursor-not-allowed hover:bg-slate-900/40"
                >
                  {t('common.action.previous')}
                </button>
                <span className="tabular-nums">
                  {t('agents.detailsTab.examplePhrases.pageOf', {
                    page,
                    total: totalPages,
                  })}
                </span>
                <button
                  type="button"
                  disabled={page === totalPages}
                  onClick={() => setPage(prev => Math.min(totalPages, prev + 1))}
                  className="rounded-lg border border-slate-700/60 px-2 py-1 text-xs text-slate-200 disabled:opacity-40 disabled:cursor-not-allowed hover:bg-slate-900/40"
                >
                  {t('common.action.next')}
                </button>
              </div>
            )}
          </div>

          <div className="space-y-2">
            {paginatedItems.map((item, index) => {
              const source = resolveSource(item);
              const isEnabled = item.enabled ?? true;
              return (
                <div
                  key={`${item.name}-${startIndex + index}`}
                  className="flex items-center justify-between gap-3 rounded-lg border border-slate-700/60 bg-slate-950/60 px-3 py-2"
                >
                  <div className="flex items-center gap-2">
                    <span className="text-sm text-slate-100">{item.name}</span>
                    <span
                      className={`inline-flex items-center rounded-full px-2 py-0.5 text-[11px] ring-1 ${
                        source === 'system'
                          ? 'bg-slate-800/70 text-slate-200 ring-slate-700/60'
                          : 'bg-emerald-950/40 text-emerald-200 ring-emerald-800/60'
                      }`}
                    >
                      {source === 'system' ? t('profiles.apps.system') : t('tools.custom')}
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      role="switch"
                      aria-checked={isEnabled}
                      aria-disabled={disabled}
                      disabled={disabled}
                      onClick={() => handleToggle(index)}
                      className={`relative inline-flex h-6 w-11 items-center rounded-full transition ${
                        isEnabled ? 'bg-emerald-500' : 'bg-slate-700'
                      } ${disabled ? 'cursor-not-allowed opacity-60' : 'cursor-pointer'}`}
                    >
                      <span
                        className={`inline-block h-5 w-5 transform rounded-full bg-white shadow transition ${
                          isEnabled ? 'translate-x-5' : 'translate-x-1'
                        }`}
                      />
                    </button>
                    {source === 'custom' && (
                      <button
                        type="button"
                        onClick={() => handleRemove(index)}
                        disabled={disabled}
                        className="inline-flex items-center justify-center rounded-lg border border-slate-700/60 px-2 py-2 text-slate-300 hover:text-red-400 disabled:opacity-50 disabled:cursor-not-allowed"
                        title={t('common.action.remove')}
                      >
                        <X size={14} />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <input
          type="text"
          className="w-full rounded-lg border border-slate-700/60 bg-slate-950/60 px-3 py-2 text-sm text-slate-100 focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500 disabled:cursor-not-allowed disabled:opacity-50"
          value={newTrait}
          onChange={e => setNewTrait(e.target.value)}
          onKeyDown={e => {
            if (e.key === 'Enter') {
              e.preventDefault();
              handleAdd();
            }
          }}
          placeholder={resolvedAddPlaceholder}
          disabled={disabled}
        />
        <button
          type="button"
          onClick={handleAdd}
          disabled={disabled}
          className="inline-flex items-center justify-center gap-2 rounded-xl border border-slate-700/60 px-3 py-2 text-sm text-slate-200 hover:bg-slate-900/40 disabled:cursor-not-allowed disabled:opacity-50"
        >
          <Plus size={14} />
          {resolvedAddLabel}
        </button>
      </div>
    </div>
  );
}

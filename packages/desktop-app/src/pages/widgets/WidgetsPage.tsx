import { useTypedTranslation } from '@/i18n';

import { useCallback, useEffect, useMemo, useState } from 'react';

import { LayoutGrid, ListOrdered, RefreshCw, RotateCcw, Save, Trash2 } from 'lucide-react';

import { Dialog } from '../../components/Dialog';
import { ListCard } from '../../components/ListCard';
import {
  DetailView,
  FilterPill,
  FooterAction,
  SearchList,
  SearchListLayout,
  TabConfig,
} from '../../components/layouts';
import { useToast } from '../../hooks/useToast';
import { WidgetDetailsTab } from './components/tabs/WidgetDetailsTab';
import {
  WIDGET_TYPE_OPTIONS,
  type WidgetListItem,
  type WidgetType,
  type WidgetUpdatePayload,
  getWidgetTypeLabelKey,
} from './widget-types';

const WIDGETS_STORAGE_KEY = 'builder:widgets:v1';

const WIDGET_TYPE_SET = new Set<WidgetType>(WIDGET_TYPE_OPTIONS);

const normalizeWidgetType = (value: unknown): WidgetType =>
  typeof value === 'string' && WIDGET_TYPE_SET.has(value as WidgetType)
    ? (value as WidgetType)
    : 'metric_tiles';

const toValidOrder = (value: unknown, fallbackOrder: number): number => {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    return Math.floor(value);
  }
  if (typeof value === 'string') {
    const parsed = Number.parseInt(value.trim(), 10);
    if (Number.isInteger(parsed) && parsed >= 0) {
      return parsed;
    }
  }
  return fallbackOrder;
};

const normalizeStoredWidgets = (value: unknown): WidgetListItem[] => {
  if (!Array.isArray(value)) {
    return [];
  }

  const items: WidgetListItem[] = [];
  for (let index = 0; index < value.length; index += 1) {
    const raw = value[index];
    if (!raw || typeof raw !== 'object') {
      continue;
    }
    const record = raw as Record<string, unknown>;
    const id = typeof record.id === 'string' ? record.id.trim() : '';
    const name = typeof record.name === 'string' ? record.name.trim() : '';
    if (!id || !name) {
      continue;
    }

    const createdAtRaw = typeof record.createdAt === 'string' ? record.createdAt.trim() : '';
    const createdAt = createdAtRaw || new Date().toISOString();
    const description =
      typeof record.description === 'string' ? record.description.trim() : undefined;

    items.push({
      id,
      name,
      description: description || undefined,
      createdAt,
      widgetType: normalizeWidgetType(record.widgetType),
      order: toValidOrder(record.order, index + 1),
    });
  }

  return items;
};

const buildWidgetSlug = (value: string): string => {
  const slug = value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug || 'widget';
};

const createWidgetId = (name: string, existingIds: Set<string>): string => {
  const base = buildWidgetSlug(name);
  if (!existingIds.has(base)) {
    return base;
  }
  let suffix = 2;
  let candidate = `${base}-${suffix}`;
  while (existingIds.has(candidate)) {
    suffix += 1;
    candidate = `${base}-${suffix}`;
  }
  return candidate;
};

export function WidgetsPage() {
  const { t } = useTypedTranslation();
  const toast = useToast();
  const [widgets, setWidgets] = useState<WidgetListItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedWidgetId, setSelectedWidgetId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);

  const [resetSignal, setResetSignal] = useState(0);
  const [saveSignal, setSaveSignal] = useState(0);
  const [isDirty, setIsDirty] = useState(false);
  const [isSaving, setIsSaving] = useState(false);

  const [newWidgetName, setNewWidgetName] = useState('');
  const [newWidgetDescription, setNewWidgetDescription] = useState('');
  const [newWidgetType, setNewWidgetType] = useState<WidgetType>('metric_tiles');
  const [newWidgetOrder, setNewWidgetOrder] = useState('1');
  const [isCreating, setIsCreating] = useState(false);

  const persistWidgets = useCallback((nextWidgets: WidgetListItem[]) => {
    setWidgets(nextWidgets);
    try {
      window.localStorage.setItem(WIDGETS_STORAGE_KEY, JSON.stringify(nextWidgets));
    } catch (error) {
      console.warn('Failed to persist widgets:', error);
    }
  }, []);

  const loadWidgets = useCallback(() => {
    try {
      setLoading(true);
      const raw = window.localStorage.getItem(WIDGETS_STORAGE_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      const nextWidgets = normalizeStoredWidgets(parsed);
      setWidgets(nextWidgets);
      setSelectedWidgetId(prev =>
        prev && nextWidgets.some(widget => widget.id === prev) ? prev : null
      );
    } catch (error) {
      console.error('Failed to load widgets from storage:', error);
      setWidgets([]);
      setSelectedWidgetId(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadWidgets();
  }, [loadWidgets]);

  const handleRefresh = useCallback(() => {
    setIsRefreshing(true);
    loadWidgets();
    setIsRefreshing(false);
  }, [loadWidgets]);

  const selectedWidget = widgets.find(widget => widget.id === selectedWidgetId) || null;

  const filteredWidgets = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    const sorted = [...widgets].sort((a, b) => {
      if (a.order !== b.order) {
        return a.order - b.order;
      }
      return a.name.localeCompare(b.name);
    });
    if (!query) {
      return sorted;
    }

    return sorted.filter(widget =>
      [widget.name, widget.description || '', widget.widgetType, String(widget.order)]
        .join(' ')
        .toLowerCase()
        .includes(query)
    );
  }, [searchQuery, widgets]);

  const filters: FilterPill[] = [
    { id: 'all', label: t('common.action.all'), count: filteredWidgets.length },
  ];

  const handleCreateWidget = useCallback(() => {
    const trimmedName = newWidgetName.trim();
    const trimmedDescription = newWidgetDescription.trim();
    const parsedOrder = Number.parseInt(newWidgetOrder.trim(), 10);

    if (!trimmedName) {
      toast.error(t('widgetsManagement.validation.nameRequired'));
      return;
    }
    if (!Number.isInteger(parsedOrder) || parsedOrder < 0) {
      toast.error(t('widgetsManagement.validation.orderInvalid'));
      return;
    }

    setIsCreating(true);
    try {
      const existingIds = new Set(widgets.map(widget => widget.id));
      const newWidget: WidgetListItem = {
        id: createWidgetId(trimmedName, existingIds),
        name: trimmedName,
        description: trimmedDescription || undefined,
        createdAt: new Date().toISOString(),
        widgetType: newWidgetType,
        order: parsedOrder,
      };

      const nextWidgets = [...widgets, newWidget];
      persistWidgets(nextWidgets);
      setSelectedWidgetId(newWidget.id);
      setShowCreateModal(false);
      setNewWidgetName('');
      setNewWidgetDescription('');
      setNewWidgetType('metric_tiles');
      setNewWidgetOrder(String(nextWidgets.length + 1));
      toast.success(t('widgetsManagement.toasts.created', { name: trimmedName }));
    } catch (error) {
      console.error('Failed to create widget:', error);
      toast.error(t('widgetsManagement.toasts.createFailed'));
    } finally {
      setIsCreating(false);
    }
  }, [
    newWidgetDescription,
    newWidgetName,
    newWidgetOrder,
    newWidgetType,
    persistWidgets,
    toast,
    widgets,
  ]);

  const handleUpdateWidget = useCallback(
    async (widgetId: string, payload: WidgetUpdatePayload) => {
      const nextWidgets = widgets.map(widget =>
        widget.id === widgetId
          ? {
              ...widget,
              name: payload.name.trim(),
              description: payload.description.trim() || undefined,
              widgetType: payload.widgetType,
              order: payload.order,
            }
          : widget
      );
      persistWidgets(nextWidgets);
    },
    [persistWidgets, widgets]
  );

  const handleDeleteWidget = useCallback(() => {
    if (!selectedWidget) {
      return;
    }

    if (!confirm(t('widgetsManagement.confirmDelete', { name: selectedWidget.name }))) {
      return;
    }

    setIsDeleting(true);
    try {
      const nextWidgets = widgets.filter(widget => widget.id !== selectedWidget.id);
      persistWidgets(nextWidgets);
      setSelectedWidgetId(null);
      toast.success(t('widgetsManagement.toasts.deleted', { name: selectedWidget.name }));
    } catch (error) {
      console.error('Failed to delete widget:', error);
      toast.error(t('widgetsManagement.toasts.deleteFailed'));
    } finally {
      setIsDeleting(false);
    }
  }, [persistWidgets, selectedWidget, toast, widgets]);

  const tabs: TabConfig[] = useMemo(
    () => [
      {
        id: 'details',
        label: t('widgetsManagement.tabs.details'),
        icon: <LayoutGrid size={16} />,
        component: WidgetDetailsTab,
        additionalProps: {
          onUpdateWidget: handleUpdateWidget,
          onDirtyChange: setIsDirty,
          onSavingChange: setIsSaving,
          resetSignal,
          saveSignal,
        },
      },
    ],
    [handleUpdateWidget, resetSignal, saveSignal, t]
  );

  const footerLeftActions: FooterAction[] = selectedWidget
    ? [
        {
          id: 'reset',
          label: t('common.action.resetChanges'),
          variant: 'secondary',
          icon: <RotateCcw size={16} />,
          onClick: () => setResetSignal(previous => previous + 1),
          disabled: !isDirty || isSaving,
        },
        {
          id: 'delete',
          label: isDeleting ? t('common.status.deleting') : t('common.action.delete'),
          variant: 'danger',
          icon: <Trash2 size={16} />,
          onClick: handleDeleteWidget,
          disabled: isDeleting || isSaving,
        },
        {
          id: 'save',
          label: isSaving ? t('common.status.saving') : t('common.action.saveChanges'),
          variant: 'primary',
          icon: <Save size={16} />,
          onClick: () => setSaveSignal(previous => previous + 1),
          disabled: !isDirty || isSaving,
        },
      ]
    : [];

  useEffect(() => {
    if (showCreateModal) {
      setNewWidgetOrder(String(widgets.length + 1));
    }
  }, [showCreateModal, widgets.length]);

  return (
    <div className="flex h-full flex-col">
      <SearchListLayout selectedId={selectedWidgetId} onBack={() => setSelectedWidgetId(null)}>
        <SearchList<WidgetListItem>
          items={filteredWidgets}
          selectedId={selectedWidgetId}
          onSelect={setSelectedWidgetId}
          loading={loading}
          searchQuery={searchQuery}
          onSearchChange={setSearchQuery}
          searchPlaceholder={t('widgetsManagement.searchPlaceholder')}
          filters={filters}
          activeFilter="all"
          onFilterChange={() => {}}
          pageTitle={t('widgetsManagement.title')}
          pageDescription={t('widgetsManagement.pageDescription')}
          emptyStateTitle={t('widgetsManagement.emptyStateTitle')}
          emptyStateDescription={t('widgetsManagement.emptyStateDescription')}
          noResultsTitle={t('widgetsManagement.noResultsTitle')}
          noResultsDescription={t('widgetsManagement.noResultsDescription')}
          onCreateAction={() => setShowCreateModal(true)}
          createButtonText={t('widgetsManagement.createButtonText')}
          headerActions={
            <div className="flex items-center gap-1">
              <button
                onClick={handleRefresh}
                disabled={isRefreshing || loading}
                className="p-1.5 text-slate-500 hover:text-slate-300 hover:bg-slate-700 rounded transition-colors disabled:opacity-50"
                title={t('common.action.refresh')}
              >
                <RefreshCw size={16} className={isRefreshing ? 'animate-spin' : ''} />
              </button>
            </div>
          }
          renderItem={(item, _isSelected, onClick) => (
            <ListCard
              id={item.id}
              title={item.name}
              description={t('widgetsManagement.list.itemDescription', {
                description: item.description || t('widgetsManagement.list.noDescription'),
                type: t(getWidgetTypeLabelKey(item.widgetType)),
                order: item.order,
              })}
              onClick={onClick}
              icon={<LayoutGrid size={14} />}
              actionLabel={t('common.action.configure')}
            />
          )}
        />

        <DetailView<WidgetListItem>
          item={selectedWidget}
          tabs={tabs}
          actions={[]}
          title={selectedWidget?.name || t('widgetsManagement.detail.fallbackTitle')}
          subtitle={
            selectedWidget
              ? t('widgetsManagement.detail.subtitle', {
                  type: t(getWidgetTypeLabelKey(selectedWidget.widgetType)),
                  order: selectedWidget.order,
                })
              : undefined
          }
          emptyStateTitle={t('widgetsManagement.detail.emptyStateTitle')}
          emptyStateDescription={t('widgetsManagement.detail.emptyStateDescription')}
          onBack={() => setSelectedWidgetId(null)}
          footerLeftActions={footerLeftActions}
        />
      </SearchListLayout>

      <Dialog
        isOpen={showCreateModal}
        onClose={() => setShowCreateModal(false)}
        title={t('widgetsManagement.createDialogTitle')}
        maxWidth="sm"
      >
        <div className="space-y-4">
          <div>
            <label className="block text-xs font-medium uppercase tracking-wide text-neutral-500 dark:text-neutral-400 mb-1">
              {t('widgetsManagement.fields.name')}
            </label>
            <input
              type="text"
              value={newWidgetName}
              onChange={event => setNewWidgetName(event.target.value)}
              placeholder={t('widgetsManagement.placeholders.widgetName')}
              className="w-full rounded-xl border border-neutral-200 bg-white px-3 py-2 text-sm shadow-inner focus:border-sky-400 focus:outline-none dark:border-slate-700/60 dark:bg-slate-950/80 dark:text-slate-100"
            />
          </div>

          <div>
            <label className="block text-xs font-medium uppercase tracking-wide text-neutral-500 dark:text-neutral-400 mb-1">
              {t('widgetsManagement.fields.description')}
            </label>
            <textarea
              value={newWidgetDescription}
              onChange={event => setNewWidgetDescription(event.target.value)}
              placeholder={t('widgetsManagement.placeholders.widgetDescription')}
              rows={3}
              className="w-full rounded-xl border border-neutral-200 bg-white px-3 py-2 text-sm shadow-inner focus:border-sky-400 focus:outline-none dark:border-slate-700/60 dark:bg-slate-950/80 dark:text-slate-100 resize-none"
            />
          </div>

          <div>
            <label className="block text-xs font-medium uppercase tracking-wide text-neutral-500 dark:text-neutral-400 mb-1">
              {t('widgetsManagement.fields.widgetType')}
            </label>
            <select
              value={newWidgetType}
              onChange={event => setNewWidgetType(normalizeWidgetType(event.target.value))}
              className="w-full rounded-xl border border-neutral-200 bg-white px-3 py-2 text-sm shadow-inner focus:border-sky-400 focus:outline-none dark:border-slate-700/60 dark:bg-slate-950/80 dark:text-slate-100"
            >
              {WIDGET_TYPE_OPTIONS.map(option => (
                <option key={option} value={option}>
                  {t(getWidgetTypeLabelKey(option))}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-xs font-medium uppercase tracking-wide text-neutral-500 dark:text-neutral-400 mb-1">
              <span className="inline-flex items-center gap-1">
                <ListOrdered size={14} />
                {t('widgetsManagement.fields.order')}
              </span>
            </label>
            <input
              type="number"
              min={0}
              step={1}
              value={newWidgetOrder}
              onChange={event => setNewWidgetOrder(event.target.value)}
              className="w-full rounded-xl border border-neutral-200 bg-white px-3 py-2 text-sm shadow-inner focus:border-sky-400 focus:outline-none dark:border-slate-700/60 dark:bg-slate-950/80 dark:text-slate-100"
            />
          </div>

          <div className="flex justify-end gap-3 pt-2">
            <button
              type="button"
              onClick={() => setShowCreateModal(false)}
              className="rounded-xl border border-neutral-300 dark:border-slate-600 px-4 py-2 text-sm font-medium text-neutral-600 dark:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-slate-700 transition-colors duration-200"
            >
              {t('common.action.cancel')}
            </button>
            <button
              type="button"
              onClick={handleCreateWidget}
              disabled={isCreating || !newWidgetName.trim()}
              className="rounded-xl bg-sky-600 px-4 py-2 text-sm font-medium text-white hover:bg-sky-500 transition-colors duration-200 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {isCreating ? t('common.status.creating') : t('common.action.create')}
            </button>
          </div>
        </div>
      </Dialog>
    </div>
  );
}

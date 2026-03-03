import { useTypedTranslation } from '@/i18n';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { AlertCircle, CheckCircle, LayoutGrid, ListOrdered, Type } from 'lucide-react';

import { DetailSectionCard } from '../../../../components/DetailSectionCard';
import {
  WIDGET_TYPE_OPTIONS,
  type WidgetListItem,
  type WidgetType,
  type WidgetUpdatePayload,
  getWidgetTypeLabelKey,
} from '../../widget-types';

interface WidgetDetailsTabProps {
  item: WidgetListItem;
  onUpdateWidget?: (widgetId: string, payload: WidgetUpdatePayload) => Promise<void>;
  onDirtyChange?: (dirty: boolean) => void;
  onSavingChange?: (saving: boolean) => void;
  resetSignal?: number;
  saveSignal?: number;
}

const WIDGET_TYPE_SET = new Set<WidgetType>(WIDGET_TYPE_OPTIONS);

const normalizeType = (value: string): WidgetType =>
  WIDGET_TYPE_SET.has(value as WidgetType) ? (value as WidgetType) : 'metric_tiles';

export function WidgetDetailsTab({
  item,
  onUpdateWidget,
  onDirtyChange,
  onSavingChange,
  resetSignal,
  saveSignal,
}: WidgetDetailsTabProps) {
  const { t } = useTypedTranslation();
  const [widgetName, setWidgetName] = useState(item.name);
  const [widgetDescription, setWidgetDescription] = useState(item.description ?? '');
  const [widgetType, setWidgetType] = useState<WidgetType>(item.widgetType);
  const [orderInput, setOrderInput] = useState(String(item.order));
  const [_saving, setSaving] = useState(false);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const previousWidgetIdRef = useRef<string | null>(null);
  const lastResetSignalRef = useRef<number | undefined>(resetSignal);
  const lastSaveSignalRef = useRef<number | undefined>(saveSignal);

  useEffect(() => {
    const previousId = previousWidgetIdRef.current;
    const switchedWidgets = previousId !== null && previousId !== item.id;

    setWidgetName(item.name);
    setWidgetDescription(item.description ?? '');
    setWidgetType(item.widgetType);
    setOrderInput(String(item.order));

    if (switchedWidgets) {
      setSuccessMessage(null);
    }
    setErrorMessage(null);
    previousWidgetIdRef.current = item.id;
  }, [item.description, item.id, item.name, item.order, item.widgetType]);

  const parsedOrder = useMemo(() => Number.parseInt(orderInput.trim(), 10), [orderInput]);
  const hasValidOrder = Number.isInteger(parsedOrder) && parsedOrder >= 0;

  const currentSnapshot = useMemo(
    () =>
      JSON.stringify({
        name: widgetName.trim(),
        description: widgetDescription.trim(),
        widgetType,
        order: hasValidOrder ? parsedOrder : null,
      }),
    [hasValidOrder, parsedOrder, widgetDescription, widgetName, widgetType]
  );

  const initialSnapshot = useMemo(
    () =>
      JSON.stringify({
        name: item.name.trim(),
        description: (item.description ?? '').trim(),
        widgetType: item.widgetType,
        order: item.order,
      }),
    [item.description, item.name, item.order, item.widgetType]
  );

  const hasChanges = currentSnapshot !== initialSnapshot;

  const handleReset = useCallback(() => {
    setWidgetName(item.name);
    setWidgetDescription(item.description ?? '');
    setWidgetType(item.widgetType);
    setOrderInput(String(item.order));
    setSuccessMessage(null);
    setErrorMessage(null);
  }, [item.description, item.name, item.order, item.widgetType]);

  useEffect(() => {
    if (resetSignal === undefined) return;
    if (lastResetSignalRef.current === undefined) {
      lastResetSignalRef.current = resetSignal;
      return;
    }
    if (resetSignal !== lastResetSignalRef.current) {
      handleReset();
      lastResetSignalRef.current = resetSignal;
    }
  }, [handleReset, resetSignal]);

  useEffect(() => {
    onDirtyChange?.(hasChanges);
  }, [hasChanges, onDirtyChange]);

  const handleSave = useCallback(async () => {
    if (!onUpdateWidget) return;

    const trimmedName = widgetName.trim();
    const trimmedDescription = widgetDescription.trim();

    if (!trimmedName) {
      setErrorMessage(t('widgetsManagement.validation.nameRequired'));
      setSuccessMessage(null);
      return;
    }

    if (!hasValidOrder) {
      setErrorMessage(t('widgetsManagement.validation.orderInvalid'));
      setSuccessMessage(null);
      return;
    }

    if (!hasChanges) {
      setSuccessMessage(null);
      setErrorMessage(null);
      return;
    }

    setSaving(true);
    onSavingChange?.(true);
    setSuccessMessage(null);
    setErrorMessage(null);

    try {
      await onUpdateWidget(item.id, {
        name: trimmedName,
        description: trimmedDescription,
        widgetType,
        order: parsedOrder,
      });

      setWidgetName(trimmedName);
      setWidgetDescription(trimmedDescription);
      setOrderInput(String(parsedOrder));
      setSuccessMessage(t('widgetsManagement.toasts.updated'));
    } catch (error) {
      console.error('Failed to update widget details:', error);
      setErrorMessage(t('widgetsManagement.toasts.updateFailed'));
    } finally {
      setSaving(false);
      onSavingChange?.(false);
    }
  }, [
    hasChanges,
    hasValidOrder,
    item.id,
    onSavingChange,
    onUpdateWidget,
    parsedOrder,
    t,
    widgetDescription,
    widgetName,
    widgetType,
  ]);

  useEffect(() => {
    if (saveSignal === undefined) return;
    if (lastSaveSignalRef.current === undefined) {
      lastSaveSignalRef.current = saveSignal;
      return;
    }
    if (saveSignal !== lastSaveSignalRef.current) {
      lastSaveSignalRef.current = saveSignal;
      void handleSave();
    }
  }, [handleSave, saveSignal]);

  return (
    <div className="space-y-6 py-8">
      <DetailSectionCard
        title={t('widgetsManagement.detail.sectionTitle')}
        description={t('widgetsManagement.detail.sectionDescription')}
      >
        <div>
          <label className="block text-xs font-medium uppercase tracking-wide text-neutral-500 dark:text-neutral-400">
            <span className="inline-flex items-center gap-1">
              <Type size={14} />
              {t('widgetsManagement.fields.name')}
            </span>
          </label>
          <input
            value={widgetName}
            onChange={event => {
              setWidgetName(event.target.value);
              setSuccessMessage(null);
              setErrorMessage(null);
            }}
            placeholder={t('widgetsManagement.placeholders.widgetName')}
            className="mt-1 w-full rounded-xl border border-neutral-200 bg-white px-3 py-2 text-sm shadow-inner focus:border-sky-400 focus:outline-none dark:border-slate-700/60 dark:bg-slate-950/80 dark:text-slate-100"
          />
        </div>

        <div>
          <label className="block text-xs font-medium uppercase tracking-wide text-neutral-500 dark:text-neutral-400">
            {t('widgetsManagement.fields.description')}
          </label>
          <textarea
            value={widgetDescription}
            onChange={event => {
              setWidgetDescription(event.target.value);
              setSuccessMessage(null);
              setErrorMessage(null);
            }}
            placeholder={t('widgetsManagement.placeholders.widgetDescriptionDetail')}
            rows={4}
            className="mt-1 w-full rounded-xl border border-neutral-200 bg-white px-3 py-2 text-sm shadow-inner focus:border-sky-400 focus:outline-none dark:border-slate-700/60 dark:bg-slate-950/80 dark:text-slate-100"
          />
        </div>

        <div>
          <label className="block text-xs font-medium uppercase tracking-wide text-neutral-500 dark:text-neutral-400">
            <span className="inline-flex items-center gap-1">
              <LayoutGrid size={14} />
              {t('widgetsManagement.fields.widgetType')}
            </span>
          </label>
          <select
            value={widgetType}
            onChange={event => {
              setWidgetType(normalizeType(event.target.value));
              setSuccessMessage(null);
              setErrorMessage(null);
            }}
            className="mt-1 w-full rounded-xl border border-neutral-200 bg-white px-3 py-2 text-sm shadow-inner focus:border-sky-400 focus:outline-none dark:border-slate-700/60 dark:bg-slate-950/80 dark:text-slate-100"
          >
            {WIDGET_TYPE_OPTIONS.map(option => (
              <option key={option} value={option}>
                {t(getWidgetTypeLabelKey(option))}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label className="block text-xs font-medium uppercase tracking-wide text-neutral-500 dark:text-neutral-400">
            <span className="inline-flex items-center gap-1">
              <ListOrdered size={14} />
              {t('widgetsManagement.fields.order')}
            </span>
          </label>
          <input
            type="number"
            min={0}
            step={1}
            value={orderInput}
            onChange={event => {
              setOrderInput(event.target.value);
              setSuccessMessage(null);
              setErrorMessage(null);
            }}
            className="mt-1 w-full rounded-xl border border-neutral-200 bg-white px-3 py-2 text-sm shadow-inner focus:border-sky-400 focus:outline-none dark:border-slate-700/60 dark:bg-slate-950/80 dark:text-slate-100"
          />
          <p className="mt-1 text-xs text-neutral-500 dark:text-neutral-400">
            {t('widgetsManagement.detail.orderHint')}
          </p>
        </div>

        <div className="text-xs text-neutral-500 dark:text-neutral-400">
          {successMessage && (
            <span className="inline-flex items-center gap-1 text-green-600 dark:text-green-400">
              <CheckCircle size={14} /> {successMessage}
            </span>
          )}
          {errorMessage && (
            <span className="inline-flex items-center gap-1 text-red-500">
              <AlertCircle size={14} /> {errorMessage}
            </span>
          )}
        </div>
      </DetailSectionCard>
    </div>
  );
}

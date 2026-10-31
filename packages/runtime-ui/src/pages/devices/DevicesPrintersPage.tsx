import { type TypedTFunction, useTypedTranslation } from '@/i18n';

import { useCallback, useEffect, useMemo, useState } from 'react';

import { Printer } from 'lucide-react';

import { DetailSectionCard } from '../../components/DetailSectionCard';
import { DetailView, SearchList, SearchListLayout } from '../../components/layouts';
import type { BaseListItem, TabConfig } from '../../components/layouts';
import { executeTool } from '../../hooks/useToolsAPI';
import { type PrinterDevice, usePrinterStore } from '../../stores/printerStore';

type DevicesListItem = BaseListItem & {
  printer: PrinterDevice;
};

const formatPrinterName = (printer: PrinterDevice, t: TypedTFunction): string =>
  printer.name || printer.id || t('devicesPage.printers.unknownPrinter');

const formatPrinterSubtitle = (printer: PrinterDevice, t: TypedTFunction): string => {
  const status = printer.status
    ? printer.status
    : printer.online === false
      ? t('common.status.offline')
      : t('common.status.unknown');
  const location = printer.location ? printer.location : undefined;
  return [status, location].filter(Boolean).join(' · ');
};

const PrinterDetailsPanel = ({ item }: { item: DevicesListItem }) => {
  const { t } = useTypedTranslation();
  const printer = item.printer;
  return (
    <div className="space-y-6 py-6">
      <DetailSectionCard
        title={t('devicesPage.printers.statusCard.title')}
        description={t('devicesPage.printers.statusCard.description')}
      >
        <div className="grid gap-3 text-sm text-slate-300 sm:grid-cols-2">
          <div>
            <p className="text-xs uppercase tracking-[0.2em] text-slate-500">
              {t('devicesPage.printers.labels.name')}
            </p>
            <p className="mt-1 text-slate-100">{formatPrinterName(printer, t)}</p>
          </div>
          <div>
            <p className="text-xs uppercase tracking-[0.2em] text-slate-500">
              {t('devicesPage.printers.labels.status')}
            </p>
            <p className="mt-1 text-slate-100">{printer.status ?? t('common.status.unknown')}</p>
          </div>
          <div>
            <p className="text-xs uppercase tracking-[0.2em] text-slate-500">
              {t('devicesPage.printers.labels.default')}
            </p>
            <p className="mt-1 text-slate-100">
              {printer.isDefault ? t('common.yes') : t('common.no')}
            </p>
          </div>
          <div>
            <p className="text-xs uppercase tracking-[0.2em] text-slate-500">
              {t('devicesPage.printers.labels.online')}
            </p>
            <p className="mt-1 text-slate-100">
              {printer.online === undefined
                ? t('common.status.unknown')
                : printer.online
                  ? t('common.yes')
                  : t('common.no')}
            </p>
          </div>
          {printer.driver && (
            <div>
              <p className="text-xs uppercase tracking-[0.2em] text-slate-500">
                {t('devicesPage.printers.labels.driver')}
              </p>
              <p className="mt-1 text-slate-100">{printer.driver}</p>
            </div>
          )}
          {printer.location && (
            <div>
              <p className="text-xs uppercase tracking-[0.2em] text-slate-500">
                {t('devicesPage.printers.labels.location')}
              </p>
              <p className="mt-1 text-slate-100">{printer.location}</p>
            </div>
          )}
          {printer.port && (
            <div>
              <p className="text-xs uppercase tracking-[0.2em] text-slate-500">
                {t('devicesPage.printers.labels.port')}
              </p>
              <p className="mt-1 text-slate-100">{printer.port}</p>
            </div>
          )}
          {printer.uri && (
            <div className="sm:col-span-2">
              <p className="text-xs uppercase tracking-[0.2em] text-slate-500">
                {t('devicesPage.printers.labels.uri')}
              </p>
              <p className="mt-1 break-all text-slate-100">{printer.uri}</p>
            </div>
          )}
        </div>
      </DetailSectionCard>
    </div>
  );
};

const PrinterPrintPanel = ({ item }: { item: DevicesListItem }) => {
  const { t } = useTypedTranslation();
  const printer = item.printer;
  const [filePath, setFilePath] = useState('');
  const [jobName, setJobName] = useState('');
  const [copies, setCopies] = useState('1');
  const [duplex, setDuplex] = useState<'none' | 'long-edge' | 'short-edge'>('none');
  const [color, setColor] = useState<'color' | 'mono'>('color');
  const [quality, setQuality] = useState<'draft' | 'normal' | 'high'>('normal');
  const [dpi, setDpi] = useState('');
  const [paperSize, setPaperSize] = useState('');
  const [orientation, setOrientation] = useState<'portrait' | 'landscape'>('portrait');
  const [collate, setCollate] = useState(false);
  const [fitToPage, setFitToPage] = useState(false);
  const [pageRanges, setPageRanges] = useState('');
  const [extraOptions, setExtraOptions] = useState('');
  const [printStatus, setPrintStatus] = useState<string | null>(null);
  const [printBusy, setPrintBusy] = useState(false);

  useEffect(() => {
    setFilePath('');
    setJobName('');
    setCopies('1');
    setDuplex('none');
    setColor('color');
    setQuality('normal');
    setDpi('');
    setPaperSize('');
    setOrientation('portrait');
    setCollate(false);
    setFitToPage(false);
    setPageRanges('');
    setExtraOptions('');
    setPrintStatus(null);
    setPrintBusy(false);
  }, [printer.id]);

  const parseExtraOptions = useCallback(() => {
    const options: Record<string, string> = {};
    const lines = extraOptions
      .split(/\r?\n/)
      .map(line => line.trim())
      .filter(Boolean);
    for (const line of lines) {
      const [key, ...rest] = line.split('=');
      if (!key) continue;
      options[key.trim()] = rest.join('=').trim();
    }
    return Object.keys(options).length > 0 ? options : undefined;
  }, [extraOptions]);

  const handlePrint = useCallback(async () => {
    if (!filePath.trim()) {
      setPrintStatus(t('devicesPage.printers.print.status.provideFilePath'));
      return;
    }

    setPrintBusy(true);
    setPrintStatus(null);
    try {
      const args: Record<string, any> = {
        action: 'print',
        printerId: printer.id,
        filePath: filePath.trim(),
      };

      if (jobName.trim()) args.jobName = jobName.trim();
      const parsedCopies = Number(copies);
      if (Number.isFinite(parsedCopies) && parsedCopies > 0) args.copies = parsedCopies;
      if (duplex !== 'none') args.duplex = duplex;
      if (color) args.color = color;
      if (quality) args.quality = quality;
      const parsedDpi = Number(dpi);
      if (Number.isFinite(parsedDpi) && parsedDpi > 0) args.dpi = parsedDpi;
      if (paperSize.trim()) args.paperSize = paperSize.trim();
      if (orientation) args.orientation = orientation;
      if (collate) args.collate = true;
      if (fitToPage) args.fitToPage = true;
      if (pageRanges.trim()) args.pageRanges = pageRanges.trim();
      const options = parseExtraOptions();
      if (options) args.options = options;

      const result = await executeTool({
        toolName: 'p1_device',
        args: {
          device: 'printers',
          action: 'print',
          args,
        },
        x_aglit_ai_tool_reason: 'UI: Print file',
      });

      if (!result.success) {
        throw new Error(result.error || t('devicesPage.printers.print.status.requestFailed'));
      }

      const message =
        result.data && typeof result.data === 'object' && 'jobId' in result.data
          ? t('devicesPage.printers.print.status.submittedWithJobId', {
              jobId: (result.data as { jobId?: string }).jobId ?? t('common.status.unknown'),
            })
          : t('devicesPage.printers.print.status.submitted');
      setPrintStatus(message);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setPrintStatus(message);
    } finally {
      setPrintBusy(false);
    }
  }, [
    collate,
    color,
    copies,
    dpi,
    duplex,
    filePath,
    fitToPage,
    jobName,
    orientation,
    pageRanges,
    paperSize,
    parseExtraOptions,
    printer.id,
    quality,
    t,
  ]);

  return (
    <div className="space-y-6 py-6">
      <DetailSectionCard
        title={t('devicesPage.printers.print.title')}
        description={t('devicesPage.printers.print.description')}
      >
        <div className="grid gap-4 text-sm text-slate-300">
          <div>
            <label className="block text-xs font-medium uppercase tracking-wide text-slate-400 mb-1">
              {t('devicesPage.printers.print.fields.filePath')}
            </label>
            <input
              type="text"
              value={filePath}
              onChange={e => setFilePath(e.target.value)}
              placeholder={t('devicesPage.printers.print.placeholders.filePath')}
              className="w-full rounded-xl border border-slate-700/60 bg-slate-950/80 px-3 py-2 text-sm text-slate-100 shadow-inner focus:border-sky-400 focus:outline-none"
            />
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="block text-xs font-medium uppercase tracking-wide text-slate-400 mb-1">
                {t('devicesPage.printers.print.fields.jobName')}
              </label>
              <input
                type="text"
                value={jobName}
                onChange={e => setJobName(e.target.value)}
                placeholder={t('devicesPage.printers.print.placeholders.jobName')}
                className="w-full rounded-xl border border-slate-700/60 bg-slate-950/80 px-3 py-2 text-sm text-slate-100 shadow-inner focus:border-sky-400 focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-medium uppercase tracking-wide text-slate-400 mb-1">
                {t('devicesPage.printers.print.fields.copies')}
              </label>
              <input
                type="number"
                min={1}
                value={copies}
                onChange={e => setCopies(e.target.value)}
                className="w-full rounded-xl border border-slate-700/60 bg-slate-950/80 px-3 py-2 text-sm text-slate-100 shadow-inner focus:border-sky-400 focus:outline-none"
              />
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="block text-xs font-medium uppercase tracking-wide text-slate-400 mb-1">
                {t('devicesPage.printers.print.fields.duplex')}
              </label>
              <select
                value={duplex}
                onChange={e => setDuplex(e.target.value as typeof duplex)}
                className="w-full rounded-xl border border-slate-700/60 bg-slate-950/80 px-3 py-2 text-sm text-slate-100 shadow-inner focus:border-sky-400 focus:outline-none"
              >
                <option value="none">{t('devicesPage.printers.print.options.duplex.none')}</option>
                <option value="long-edge">
                  {t('devicesPage.printers.print.options.duplex.longEdge')}
                </option>
                <option value="short-edge">
                  {t('devicesPage.printers.print.options.duplex.shortEdge')}
                </option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium uppercase tracking-wide text-slate-400 mb-1">
                {t('devicesPage.printers.print.fields.color')}
              </label>
              <select
                value={color}
                onChange={e => setColor(e.target.value as typeof color)}
                className="w-full rounded-xl border border-slate-700/60 bg-slate-950/80 px-3 py-2 text-sm text-slate-100 shadow-inner focus:border-sky-400 focus:outline-none"
              >
                <option value="color">{t('devicesPage.printers.print.options.color.color')}</option>
                <option value="mono">{t('devicesPage.printers.print.options.color.mono')}</option>
              </select>
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="block text-xs font-medium uppercase tracking-wide text-slate-400 mb-1">
                {t('devicesPage.printers.print.fields.quality')}
              </label>
              <select
                value={quality}
                onChange={e => setQuality(e.target.value as typeof quality)}
                className="w-full rounded-xl border border-slate-700/60 bg-slate-950/80 px-3 py-2 text-sm text-slate-100 shadow-inner focus:border-sky-400 focus:outline-none"
              >
                <option value="draft">
                  {t('devicesPage.printers.print.options.quality.draft')}
                </option>
                <option value="normal">
                  {t('devicesPage.printers.print.options.quality.normal')}
                </option>
                <option value="high">{t('devicesPage.printers.print.options.quality.high')}</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium uppercase tracking-wide text-slate-400 mb-1">
                {t('devicesPage.printers.print.fields.dpi')}
              </label>
              <input
                type="number"
                min={75}
                value={dpi}
                onChange={e => setDpi(e.target.value)}
                placeholder={t('devicesPage.printers.print.placeholders.dpi')}
                className="w-full rounded-xl border border-slate-700/60 bg-slate-950/80 px-3 py-2 text-sm text-slate-100 shadow-inner focus:border-sky-400 focus:outline-none"
              />
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="block text-xs font-medium uppercase tracking-wide text-slate-400 mb-1">
                {t('devicesPage.printers.print.fields.paperSize')}
              </label>
              <input
                type="text"
                value={paperSize}
                onChange={e => setPaperSize(e.target.value)}
                placeholder={t('devicesPage.printers.print.placeholders.paperSize')}
                className="w-full rounded-xl border border-slate-700/60 bg-slate-950/80 px-3 py-2 text-sm text-slate-100 shadow-inner focus:border-sky-400 focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-medium uppercase tracking-wide text-slate-400 mb-1">
                {t('devicesPage.printers.print.fields.orientation')}
              </label>
              <select
                value={orientation}
                onChange={e => setOrientation(e.target.value as typeof orientation)}
                className="w-full rounded-xl border border-slate-700/60 bg-slate-950/80 px-3 py-2 text-sm text-slate-100 shadow-inner focus:border-sky-400 focus:outline-none"
              >
                <option value="portrait">
                  {t('devicesPage.printers.print.options.orientation.portrait')}
                </option>
                <option value="landscape">
                  {t('devicesPage.printers.print.options.orientation.landscape')}
                </option>
              </select>
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <label className="flex items-center gap-2 text-xs uppercase tracking-wide text-slate-400">
              <input
                type="checkbox"
                checked={collate}
                onChange={e => setCollate(e.target.checked)}
                className="h-4 w-4 rounded border-slate-700 bg-slate-900"
              />
              {t('devicesPage.printers.print.fields.collate')}
            </label>
            <label className="flex items-center gap-2 text-xs uppercase tracking-wide text-slate-400">
              <input
                type="checkbox"
                checked={fitToPage}
                onChange={e => setFitToPage(e.target.checked)}
                className="h-4 w-4 rounded border-slate-700 bg-slate-900"
              />
              {t('devicesPage.printers.print.fields.fitToPage')}
            </label>
          </div>

          <div>
            <label className="block text-xs font-medium uppercase tracking-wide text-slate-400 mb-1">
              {t('devicesPage.printers.print.fields.pageRanges')}
            </label>
            <input
              type="text"
              value={pageRanges}
              onChange={e => setPageRanges(e.target.value)}
              placeholder={t('devicesPage.printers.print.placeholders.pageRanges')}
              className="w-full rounded-xl border border-slate-700/60 bg-slate-950/80 px-3 py-2 text-sm text-slate-100 shadow-inner focus:border-sky-400 focus:outline-none"
            />
          </div>

          <div>
            <label className="block text-xs font-medium uppercase tracking-wide text-slate-400 mb-1">
              {t('devicesPage.printers.print.fields.extraOptions')}
            </label>
            <textarea
              value={extraOptions}
              onChange={e => setExtraOptions(e.target.value)}
              placeholder={t('devicesPage.printers.print.placeholders.extraOptions')}
              rows={3}
              className="w-full rounded-xl border border-slate-700/60 bg-slate-950/80 px-3 py-2 text-sm text-slate-100 shadow-inner focus:border-sky-400 focus:outline-none"
            />
          </div>

          {printStatus && (
            <div className="rounded-xl border border-slate-800/70 bg-slate-950/70 px-3 py-2 text-xs text-slate-300">
              {printStatus}
            </div>
          )}

          <div className="flex items-center justify-end">
            <button
              type="button"
              onClick={() => void handlePrint()}
              disabled={printBusy || !filePath.trim()}
              className="rounded-xl border border-sky-400/40 bg-sky-500/20 px-4 py-2 text-sm font-medium text-sky-100 transition-colors duration-200 hover:border-sky-400/60 hover:bg-sky-500/30 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {printBusy
                ? t('devicesPage.printers.print.printing')
                : t('devicesPage.printers.print.print')}
            </button>
          </div>
        </div>
      </DetailSectionCard>
    </div>
  );
};

export function DevicesPrintersPage() {
  const { t } = useTypedTranslation();
  const printers = usePrinterStore(state => state.printers);
  const loading = usePrinterStore(state => state.loading);
  const error = usePrinterStore(state => state.error);
  const loadPrinters = usePrinterStore(state => state.loadPrinters);
  const lastFetchedAt = usePrinterStore(state => state.lastFetchedAt);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');

  const refreshPrinters = useCallback(async () => {
    await loadPrinters({ includeOffline: true });
  }, [loadPrinters]);

  useEffect(() => {
    const isFresh = lastFetchedAt ? Date.now() - lastFetchedAt < 30_000 : false;
    if (!isFresh) {
      void refreshPrinters();
    }
  }, [lastFetchedAt, refreshPrinters]);

  const printerItems = useMemo(() => {
    const now = new Date().toISOString();
    return printers.map(printer => ({
      id: printer.id,
      name: formatPrinterName(printer, t),
      description: formatPrinterSubtitle(printer, t),
      icon: <Printer className="h-4 w-4" />,
      createdAt: now,
      printer,
    }));
  }, [printers, t]);

  const filteredItems = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    if (!query) return printerItems;
    return printerItems.filter(item =>
      [item.name, item.description, item.printer.id]
        .filter(Boolean)
        .join(' ')
        .toLowerCase()
        .includes(query)
    );
  }, [printerItems, searchQuery]);

  const selectedItem = useMemo(
    () => printerItems.find(item => item.id === selectedId) ?? null,
    [printerItems, selectedId]
  );

  const detailTabs = useMemo<TabConfig[]>(() => {
    if (!selectedItem) return [];
    return [
      {
        id: 'details',
        label: t('devicesPage.printers.tabs.details'),
        component: PrinterDetailsPanel,
      },
      {
        id: 'print',
        label: t('devicesPage.printers.tabs.print'),
        component: PrinterPrintPanel,
      },
    ];
  }, [selectedItem, t]);

  return (
    <div className="flex h-full flex-col">
      <SearchListLayout selectedId={selectedId} onBack={() => setSelectedId(null)}>
        <SearchList<DevicesListItem>
          items={filteredItems}
          selectedId={selectedId ?? undefined}
          onSelect={setSelectedId}
          loading={loading}
          error={error}
          searchQuery={searchQuery}
          onSearchChange={setSearchQuery}
          searchPlaceholder={t('devicesPage.printers.list.searchPlaceholder')}
          pageTitle={t('devicesPage.printers.list.pageTitle')}
          pageDescription={t('devicesPage.printers.list.pageDescription')}
          emptyStateTitle={t('devicesPage.printers.list.emptyStateTitle')}
          emptyStateDescription={t('devicesPage.printers.list.emptyStateDescription')}
          noResultsTitle={t('devicesPage.printers.list.noResultsTitle')}
          noResultsDescription={t('devicesPage.printers.list.noResultsDescription')}
        />

        <DetailView<DevicesListItem>
          item={selectedItem}
          tabs={detailTabs}
          actions={[]}
          title={selectedItem?.name}
          subtitle={selectedItem ? formatPrinterSubtitle(selectedItem.printer, t) : undefined}
          emptyStateTitle={t('devicesPage.printers.detail.emptyStateTitle')}
          emptyStateDescription={t('devicesPage.printers.detail.emptyStateDescription')}
          onBack={() => setSelectedId(null)}
        />
      </SearchListLayout>
    </div>
  );
}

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

const formatPrinterName = (printer: PrinterDevice): string =>
  printer.name || printer.id || 'Unknown printer';

const formatPrinterSubtitle = (printer: PrinterDevice): string => {
  const status = printer.status ? printer.status : printer.online === false ? 'Offline' : 'Unknown';
  const location = printer.location ? printer.location : undefined;
  return [status, location].filter(Boolean).join(' · ');
};

const PrinterDetailsPanel = ({ item }: { item: DevicesListItem }) => {
  const printer = item.printer;
  return (
    <div className="space-y-6 py-6">
      <DetailSectionCard title="Printer status" description="Current printer details.">
        <div className="grid gap-3 text-sm text-slate-300 sm:grid-cols-2">
          <div>
            <p className="text-xs uppercase tracking-[0.2em] text-slate-500">Name</p>
            <p className="mt-1 text-slate-100">{formatPrinterName(printer)}</p>
          </div>
          <div>
            <p className="text-xs uppercase tracking-[0.2em] text-slate-500">Status</p>
            <p className="mt-1 text-slate-100">{printer.status ?? 'Unknown'}</p>
          </div>
          <div>
            <p className="text-xs uppercase tracking-[0.2em] text-slate-500">Default</p>
            <p className="mt-1 text-slate-100">{printer.isDefault ? 'Yes' : 'No'}</p>
          </div>
          <div>
            <p className="text-xs uppercase tracking-[0.2em] text-slate-500">Online</p>
            <p className="mt-1 text-slate-100">
              {printer.online === undefined ? 'Unknown' : printer.online ? 'Yes' : 'No'}
            </p>
          </div>
          {printer.driver && (
            <div>
              <p className="text-xs uppercase tracking-[0.2em] text-slate-500">Driver</p>
              <p className="mt-1 text-slate-100">{printer.driver}</p>
            </div>
          )}
          {printer.location && (
            <div>
              <p className="text-xs uppercase tracking-[0.2em] text-slate-500">Location</p>
              <p className="mt-1 text-slate-100">{printer.location}</p>
            </div>
          )}
          {printer.port && (
            <div>
              <p className="text-xs uppercase tracking-[0.2em] text-slate-500">Port</p>
              <p className="mt-1 text-slate-100">{printer.port}</p>
            </div>
          )}
          {printer.uri && (
            <div className="sm:col-span-2">
              <p className="text-xs uppercase tracking-[0.2em] text-slate-500">URI</p>
              <p className="mt-1 break-all text-slate-100">{printer.uri}</p>
            </div>
          )}
        </div>
      </DetailSectionCard>
    </div>
  );
};

const PrinterPrintPanel = ({ item }: { item: DevicesListItem }) => {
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
      setPrintStatus('Provide a file path to print.');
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
        throw new Error(result.error || 'Print request failed.');
      }

      const message =
        result.data && typeof result.data === 'object' && 'jobId' in result.data
          ? `Print submitted. Job ID: ${(result.data as { jobId?: string }).jobId ?? 'unknown'}`
          : 'Print submitted.';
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
  ]);

  return (
    <div className="space-y-6 py-6">
      <DetailSectionCard
        title="Print a file"
        description="Submit a print job from a local file path."
      >
        <div className="grid gap-4 text-sm text-slate-300">
          <div>
            <label className="block text-xs font-medium uppercase tracking-wide text-slate-400 mb-1">
              File path
            </label>
            <input
              type="text"
              value={filePath}
              onChange={e => setFilePath(e.target.value)}
              placeholder="/path/to/document.pdf"
              className="w-full rounded-xl border border-slate-700/60 bg-slate-950/80 px-3 py-2 text-sm text-slate-100 shadow-inner focus:border-sky-400 focus:outline-none"
            />
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="block text-xs font-medium uppercase tracking-wide text-slate-400 mb-1">
                Job name
              </label>
              <input
                type="text"
                value={jobName}
                onChange={e => setJobName(e.target.value)}
                placeholder="Optional job label"
                className="w-full rounded-xl border border-slate-700/60 bg-slate-950/80 px-3 py-2 text-sm text-slate-100 shadow-inner focus:border-sky-400 focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-medium uppercase tracking-wide text-slate-400 mb-1">
                Copies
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
                Duplex
              </label>
              <select
                value={duplex}
                onChange={e => setDuplex(e.target.value as typeof duplex)}
                className="w-full rounded-xl border border-slate-700/60 bg-slate-950/80 px-3 py-2 text-sm text-slate-100 shadow-inner focus:border-sky-400 focus:outline-none"
              >
                <option value="none">Single-sided</option>
                <option value="long-edge">Double-sided (long edge)</option>
                <option value="short-edge">Double-sided (short edge)</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium uppercase tracking-wide text-slate-400 mb-1">
                Color
              </label>
              <select
                value={color}
                onChange={e => setColor(e.target.value as typeof color)}
                className="w-full rounded-xl border border-slate-700/60 bg-slate-950/80 px-3 py-2 text-sm text-slate-100 shadow-inner focus:border-sky-400 focus:outline-none"
              >
                <option value="color">Color</option>
                <option value="mono">Monochrome</option>
              </select>
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="block text-xs font-medium uppercase tracking-wide text-slate-400 mb-1">
                Quality
              </label>
              <select
                value={quality}
                onChange={e => setQuality(e.target.value as typeof quality)}
                className="w-full rounded-xl border border-slate-700/60 bg-slate-950/80 px-3 py-2 text-sm text-slate-100 shadow-inner focus:border-sky-400 focus:outline-none"
              >
                <option value="draft">Draft</option>
                <option value="normal">Normal</option>
                <option value="high">High</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium uppercase tracking-wide text-slate-400 mb-1">
                DPI
              </label>
              <input
                type="number"
                min={75}
                value={dpi}
                onChange={e => setDpi(e.target.value)}
                placeholder="e.g. 300"
                className="w-full rounded-xl border border-slate-700/60 bg-slate-950/80 px-3 py-2 text-sm text-slate-100 shadow-inner focus:border-sky-400 focus:outline-none"
              />
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="block text-xs font-medium uppercase tracking-wide text-slate-400 mb-1">
                Paper size
              </label>
              <input
                type="text"
                value={paperSize}
                onChange={e => setPaperSize(e.target.value)}
                placeholder="Letter, A4"
                className="w-full rounded-xl border border-slate-700/60 bg-slate-950/80 px-3 py-2 text-sm text-slate-100 shadow-inner focus:border-sky-400 focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-medium uppercase tracking-wide text-slate-400 mb-1">
                Orientation
              </label>
              <select
                value={orientation}
                onChange={e => setOrientation(e.target.value as typeof orientation)}
                className="w-full rounded-xl border border-slate-700/60 bg-slate-950/80 px-3 py-2 text-sm text-slate-100 shadow-inner focus:border-sky-400 focus:outline-none"
              >
                <option value="portrait">Portrait</option>
                <option value="landscape">Landscape</option>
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
              Collate
            </label>
            <label className="flex items-center gap-2 text-xs uppercase tracking-wide text-slate-400">
              <input
                type="checkbox"
                checked={fitToPage}
                onChange={e => setFitToPage(e.target.checked)}
                className="h-4 w-4 rounded border-slate-700 bg-slate-900"
              />
              Fit to page
            </label>
          </div>

          <div>
            <label className="block text-xs font-medium uppercase tracking-wide text-slate-400 mb-1">
              Page ranges
            </label>
            <input
              type="text"
              value={pageRanges}
              onChange={e => setPageRanges(e.target.value)}
              placeholder="1-3,5"
              className="w-full rounded-xl border border-slate-700/60 bg-slate-950/80 px-3 py-2 text-sm text-slate-100 shadow-inner focus:border-sky-400 focus:outline-none"
            />
          </div>

          <div>
            <label className="block text-xs font-medium uppercase tracking-wide text-slate-400 mb-1">
              Extra options (key=value per line)
            </label>
            <textarea
              value={extraOptions}
              onChange={e => setExtraOptions(e.target.value)}
              placeholder="media=Letter&#10;fit-to-page"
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
              {printBusy ? 'Printing...' : 'Print'}
            </button>
          </div>
        </div>
      </DetailSectionCard>
    </div>
  );
};

export function DevicesPrintersPage() {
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
      name: formatPrinterName(printer),
      description: formatPrinterSubtitle(printer),
      icon: <Printer className="h-4 w-4" />,
      createdAt: now,
      printer,
    }));
  }, [printers]);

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
        label: 'Details',
        component: PrinterDetailsPanel,
      },
      {
        id: 'print',
        label: 'Print',
        component: PrinterPrintPanel,
      },
    ];
  }, [selectedItem]);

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
          searchPlaceholder="Search printers"
          pageTitle="Printers"
          pageDescription="Connected printers available to automation tools."
          emptyStateTitle="No printers"
          emptyStateDescription="Connect a printer to see it here."
          noResultsTitle="No matching printers"
          noResultsDescription="Try another search term."
        />

        <DetailView<DevicesListItem>
          item={selectedItem}
          tabs={detailTabs}
          actions={[]}
          title={selectedItem?.name}
          subtitle={selectedItem ? formatPrinterSubtitle(selectedItem.printer) : undefined}
          emptyStateTitle="Select a printer"
          emptyStateDescription="Choose a printer to view details and print."
          onBack={() => setSelectedId(null)}
        />
      </SearchListLayout>
    </div>
  );
}

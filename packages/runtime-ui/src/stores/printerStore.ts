import { create } from 'zustand';

import { executeTool } from '../hooks/useToolsAPI';

export type PrinterDevice = {
  id: string;
  name: string;
  status?: string;
  isDefault?: boolean;
  driver?: string;
  location?: string;
  uri?: string;
  port?: string;
  shared?: boolean;
  online?: boolean;
  makeAndModel?: string;
  platform?: string;
};

type LoadPrintersOptions = {
  includeOffline?: boolean;
};

type PrinterStoreState = {
  printers: PrinterDevice[];
  loading: boolean;
  error: string | null;
  lastFetchedAt: number | null;
  loadPrinters: (options?: LoadPrintersOptions) => Promise<PrinterDevice[]>;
};

export const usePrinterStore = create<PrinterStoreState>((set, get) => ({
  printers: [],
  loading: false,
  error: null,
  lastFetchedAt: null,
  loadPrinters: async (options = {}) => {
    if (get().loading) {
      return get().printers;
    }

    set({ loading: true, error: null });
    try {
      const result = await executeTool({
        toolName: 'p1_device',
        args: {
          device: 'printers',
          action: 'list_printers',
          args: {
            includeOffline:
              options.includeOffline !== undefined ? Boolean(options.includeOffline) : true,
          },
        },
        x_aglit_ai_tool_reason: 'UI: List printers',
      });

      if (!result.success || !result.data) {
        throw new Error(result.error || 'Unable to load printers.');
      }

      const payload = result.data as { printers?: PrinterDevice[] };
      const nextPrinters = Array.isArray(payload.printers) ? payload.printers : [];
      set({ printers: nextPrinters, loading: false, lastFetchedAt: Date.now() });
      return nextPrinters;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      set({ loading: false, error: message });
      return get().printers;
    }
  },
}));

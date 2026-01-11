import { CallToolResult } from '@aglit-ai/types';
import { execFile } from 'child_process';
import fs from 'fs';
import { promisify } from 'util';

import { ToolExecutionContext } from '../../../tool-provider-types';

const execFileAsync = promisify(execFile);

type PrinterDevice = {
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

type PrinterAction = 'list_printers' | 'print';

const TOOL_NAME = 'p1_printers';

const buildTextResponse = (summary: string, payload: Record<string, unknown>): CallToolResult => ({
  content: [
    {
      type: 'text',
      text: `${summary}\n\n${JSON.stringify(payload, null, 2)}`,
    },
  ],
  _meta: {
    toolName: TOOL_NAME,
    result: payload,
  },
});

const buildErrorResponse = (summary: string, details?: Record<string, unknown>): CallToolResult => ({
  content: [
    {
      type: 'text',
      text: details ? `${summary}\n\n${JSON.stringify(details, null, 2)}` : summary,
    },
  ],
  isError: true,
  _meta: {
    toolName: TOOL_NAME,
    error: summary,
    ...(details ? { result: details } : {}),
  },
});

const WINDOWS_STATUS_MAP: Record<number, string> = {
  0: 'Unknown',
  1: 'Other',
  2: 'Unknown',
  3: 'Idle',
  4: 'Printing',
  5: 'Warming Up',
  6: 'Stopped',
  7: 'Offline',
  8: 'Paused',
  9: 'Error',
  10: 'Busy',
  11: 'Not Available',
  12: 'Waiting',
  13: 'Processing',
  14: 'Initializing',
  15: 'Power Save',
  16: 'Pending Deletion',
  17: 'I/O Active',
  18: 'Manual Feed',
};

const resolveWindowsStatus = (status?: number): { label: string; online: boolean } => {
  const label = status !== undefined ? WINDOWS_STATUS_MAP[status] || `Status ${status}` : 'Unknown';
  const offlineStates = new Set([7, 8, 9, 11]);
  const online = status === undefined ? true : !offlineStates.has(status);
  return { label, online };
};

export class PrintersTool {
  get id(): string {
    return 'p1_printers';
  }

  get name(): string {
    return 'p1_printers';
  }

  get displayName(): string {
    return 'Printers';
  }

  get description(): string {
    return 'List printers and submit print jobs via the system print services.';
  }

  get categories(): string[] {
    return ['Printers', 'Devices'];
  }

  get providerId(): string {
    return 'printers';
  }

  get autoExecute(): boolean {
    return false;
  }

  async execute(
    args: Record<string, any>,
    _context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const action = args.action as PrinterAction | undefined;
    if (!action) {
      return buildErrorResponse('Action is required.');
    }

    try {
      switch (action) {
        case 'list_printers':
          return await this.listPrinters({ includeOffline: !!args.includeOffline });
        case 'print':
          return await this.printFile(args);
        default:
          return buildErrorResponse(`Unknown action: ${action}`);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return buildErrorResponse(`Printers tool failed: ${message}`);
    }
  }

  private async listPrinters({
    includeOffline,
  }: {
    includeOffline: boolean;
  }): Promise<CallToolResult> {
    if (process.platform === 'win32') {
      return this.listWindowsPrinters(includeOffline);
    }
    if (process.platform === 'darwin' || process.platform === 'linux') {
      return this.listCupsPrinters(includeOffline);
    }

    return buildErrorResponse('Printer discovery is not supported on this platform.');
  }

  private async listWindowsPrinters(includeOffline: boolean): Promise<CallToolResult> {
    const command =
      'Get-Printer | Select-Object Name,DriverName,PortName,Shared,Default,PrinterStatus,Location | ConvertTo-Json -Depth 3';
    const { stdout } = await execFileAsync(
      'powershell',
      ['-NoProfile', '-Command', command],
      {
        timeout: 15000,
        maxBuffer: 1024 * 1024,
      }
    );

    const raw = stdout.trim();
    const parsed = raw ? JSON.parse(raw) : [];
    const printers = (Array.isArray(parsed) ? parsed : [parsed]).filter(Boolean);

    const results: PrinterDevice[] = printers
      .map((printer: any) => {
        const statusValue = typeof printer.PrinterStatus === 'number' ? printer.PrinterStatus : undefined;
        const statusInfo = resolveWindowsStatus(statusValue);
        return {
          id: printer.Name || '',
          name: printer.Name || '',
          status: statusInfo.label,
          isDefault: Boolean(printer.Default),
          driver: printer.DriverName || undefined,
          location: printer.Location || undefined,
          port: printer.PortName || undefined,
          shared: Boolean(printer.Shared),
          online: statusInfo.online,
          platform: 'windows',
        };
      })
      .filter(printer => {
        if (!printer.id) return false;
        if (includeOffline) return true;
        return printer.online !== false;
      });

    const defaultPrinter = results.find(printer => printer.isDefault);

    return buildTextResponse('Printers listed.', {
      action: 'list_printers',
      success: true,
      printers: results,
      defaultPrinterId: defaultPrinter?.id,
    });
  }

  private async listCupsPrinters(includeOffline: boolean): Promise<CallToolResult> {
    const [listResult, defaultResult, uriResult] = await Promise.all([
      execFileAsync('lpstat', ['-p'], { timeout: 10000 }),
      execFileAsync('lpstat', ['-d'], { timeout: 10000 }).catch(() => ({ stdout: '' })),
      execFileAsync('lpstat', ['-v'], { timeout: 10000 }).catch(() => ({ stdout: '' })),
    ]);

    const uriMap = new Map<string, string>();
    const uriLines = (uriResult.stdout || '').split(/\r?\n/).filter(Boolean);
    for (const line of uriLines) {
      const match = line.match(/^device for\s+(.+?):\s+(.+)$/i);
      if (match) {
        uriMap.set(match[1].trim(), match[2].trim());
      }
    }

    let defaultPrinterId: string | undefined;
    const defaultMatch = (defaultResult.stdout || '').match(/system default destination:\s+(.+)/i);
    if (defaultMatch) {
      defaultPrinterId = defaultMatch[1].trim();
    }

    const lines = (listResult.stdout || '').split(/\r?\n/).filter(Boolean);
    const printers: PrinterDevice[] = [];
    for (const line of lines) {
      const match = line.match(/^printer\s+(\S+)\s+is\s+(.+)$/i);
      if (!match) continue;
      const id = match[1].trim();
      const status = match[2].trim();
      const online = !/disabled|paused|offline/i.test(status);
      if (!includeOffline && !online) {
        continue;
      }
      printers.push({
        id,
        name: id,
        status,
        isDefault: defaultPrinterId === id,
        uri: uriMap.get(id),
        online,
        platform: process.platform,
      });
    }

    return buildTextResponse('Printers listed.', {
      action: 'list_printers',
      success: true,
      printers,
      defaultPrinterId,
    });
  }

  private async printFile(args: Record<string, any>): Promise<CallToolResult> {
    const filePath = typeof args.filePath === 'string' ? args.filePath : '';
    if (!filePath) {
      return buildErrorResponse('filePath is required.');
    }
    if (!fs.existsSync(filePath)) {
      return buildErrorResponse('File not found.', { filePath });
    }

    const warnings: string[] = [];
    const printerId = typeof args.printerId === 'string' && args.printerId.trim()
      ? args.printerId.trim()
      : undefined;

    if (process.platform === 'win32') {
      const unsupportedFields = [
        'duplex',
        'color',
        'quality',
        'dpi',
        'paperSize',
        'orientation',
        'collate',
        'fitToPage',
        'pageRanges',
        'options',
        'copies',
      ].filter(key => args[key] !== undefined);
      if (unsupportedFields.length > 0) {
        warnings.push(`Windows print command ignores options: ${unsupportedFields.join(', ')}.`);
      }

      const cmdArgs = ['/c', 'print'];
      if (printerId) {
        cmdArgs.push(`/D:${printerId}`);
      }
      cmdArgs.push(filePath);

      await execFileAsync('cmd', cmdArgs, { timeout: 30000 });

      return buildTextResponse('Print job submitted.', {
        action: 'print',
        success: true,
        printerId,
        warnings: warnings.length > 0 ? warnings : undefined,
      });
    }

    if (process.platform !== 'darwin' && process.platform !== 'linux') {
      return buildErrorResponse('Printing is not supported on this platform.');
    }

    const lpArgs: string[] = [];
    if (printerId) {
      lpArgs.push('-d', printerId);
    }
    if (typeof args.jobName === 'string' && args.jobName.trim()) {
      lpArgs.push('-t', args.jobName.trim());
    }
    if (typeof args.copies === 'number' && Number.isFinite(args.copies) && args.copies > 0) {
      lpArgs.push('-n', String(args.copies));
    }
    if (typeof args.pageRanges === 'string' && args.pageRanges.trim()) {
      lpArgs.push('-o', `page-ranges=${args.pageRanges.trim()}`);
    }

    if (args.duplex === 'long-edge') {
      lpArgs.push('-o', 'sides=two-sided-long-edge');
    } else if (args.duplex === 'short-edge') {
      lpArgs.push('-o', 'sides=two-sided-short-edge');
    }

    if (args.color === 'mono') {
      lpArgs.push('-o', 'print-color-mode=monochrome');
      lpArgs.push('-o', 'ColorModel=Gray');
    } else if (args.color === 'color') {
      lpArgs.push('-o', 'print-color-mode=color');
    }

    if (args.quality === 'draft') {
      lpArgs.push('-o', 'print-quality=3');
    } else if (args.quality === 'normal') {
      lpArgs.push('-o', 'print-quality=4');
    } else if (args.quality === 'high') {
      lpArgs.push('-o', 'print-quality=5');
    }

    if (typeof args.dpi === 'number' && Number.isFinite(args.dpi)) {
      lpArgs.push('-o', `resolution=${Math.round(args.dpi)}dpi`);
    }

    if (typeof args.paperSize === 'string' && args.paperSize.trim()) {
      lpArgs.push('-o', `media=${args.paperSize.trim()}`);
    }

    if (args.orientation === 'portrait') {
      lpArgs.push('-o', 'orientation-requested=3');
    } else if (args.orientation === 'landscape') {
      lpArgs.push('-o', 'orientation-requested=4');
    }

    if (typeof args.collate === 'boolean') {
      lpArgs.push('-o', `collate=${args.collate ? 'true' : 'false'}`);
    }

    if (args.fitToPage) {
      lpArgs.push('-o', 'fit-to-page');
    }

    if (args.options && typeof args.options === 'object') {
      for (const [key, value] of Object.entries(args.options)) {
        if (!key) continue;
        if (value === '' || value === true || value === 'true') {
          lpArgs.push('-o', key);
        } else {
          lpArgs.push('-o', `${key}=${value}`);
        }
      }
    }

    lpArgs.push(filePath);

    const { stdout } = await execFileAsync('lp', lpArgs, { timeout: 30000 });
    const match = stdout.match(/request id is\s+(\S+)/i);
    const jobId = match ? match[1] : undefined;

    return buildTextResponse('Print job submitted.', {
      action: 'print',
      success: true,
      printerId,
      jobId,
      warnings: warnings.length > 0 ? warnings : undefined,
    });
  }
}

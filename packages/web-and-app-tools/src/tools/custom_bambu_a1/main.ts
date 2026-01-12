#!/usr/bin/env -S node --experimental-strip-types
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveToolInput } from './shared/args';
import { runTool, unwrapToolResult } from './shared/runtime';

type BambuAction =
  | 'list_printers'
  | 'get_status'
  | 'get_camera_url'
  | 'open_camera'
  | 'get_camera_snapshot'
  | 'send_print';

type PrinterRecord = {
  id?: string;
  name?: string;
  model?: string;
  host?: string;
  serial?: string;
  source?: 'system' | 'bambu';
  status?: string;
  online?: boolean;
  data?: Record<string, unknown>;
};

type ToolInput = {
  action?: BambuAction;
  printerId?: string;
  printerHost?: string;
  serial?: string;
  accessToken?: string;
  cameraUrl?: string;
  cameraSnapshotUrl?: string;
  statusUrl?: string;
  submitUrl?: string;
  listUrl?: string;
  headers?: Record<string, string>;
  statusHeaders?: Record<string, string>;
  submitHeaders?: Record<string, string>;
  cameraHeaders?: Record<string, string>;
  statusBody?: Record<string, unknown>;
  submitBody?: Record<string, unknown>;
  submitMode?: 'multipart' | 'json' | 'raw';
  filePath?: string;
  fileField?: string;
  fileName?: string;
  useSystemPrinters?: boolean;
  includeOffline?: boolean;
  openInBrowser?: boolean;
  timeoutMs?: number;
  configuredPrinters?: PrinterRecord[];
};

type ToolOutput = {
  success: boolean;
  action: BambuAction;
  printers?: PrinterRecord[];
  status?: Record<string, unknown> | string;
  cameraUrl?: string;
  cameraSnapshotPath?: string;
  job?: Record<string, unknown> | string;
  request?: {
    url: string;
    method: string;
    status?: number;
  };
  data?: Record<string, unknown>;
  error?: string;
};

const DEFAULT_TIMEOUT_MS = 25000;

const parseString = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
};

const parseBoolean = (value: unknown): boolean | undefined => {
  if (typeof value !== 'boolean') return undefined;
  return value;
};

const parseRecord = (value: unknown): Record<string, string> | undefined => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const result: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry === 'string') {
      result[key] = entry;
    }
  }
  return Object.keys(result).length ? result : undefined;
};

const parsePrinters = (value: unknown): PrinterRecord[] | undefined => {
  if (!Array.isArray(value)) return undefined;
  const printers: PrinterRecord[] = [];
  for (const entry of value) {
    if (entry && typeof entry === 'object') {
      printers.push(entry as PrinterRecord);
    }
  }
  return printers.length ? printers : undefined;
};

const getEnv = (key: string): string | undefined => {
  const value = process.env[key];
  if (!value) return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
};

const parseEnvPrinters = (): PrinterRecord[] => {
  const raw = getEnv('BAMBU_PRINTERS_JSON') || getEnv('BAMBU_PRINTERS');
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as PrinterRecord[]) : [];
  } catch {
    return [];
  }
};

const buildHeaders = (
  inputHeaders?: Record<string, string>,
  accessToken?: string
): Record<string, string> => {
  const headers: Record<string, string> = { ...(inputHeaders || {}) };
  if (accessToken) {
    if (!headers.Authorization) {
      headers.Authorization = `Bearer ${accessToken}`;
    }
    if (!headers['X-Access-Token']) {
      headers['X-Access-Token'] = accessToken;
    }
  }
  return headers;
};

const fetchWithTimeout = async (
  url: string,
  options: RequestInit,
  timeoutMs: number
): Promise<Response> => {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timeout);
  }
};

const fetchJsonOrText = async (
  url: string,
  options: RequestInit,
  timeoutMs: number
): Promise<{ status: number; data: Record<string, unknown> | string } > => {
  const response = await fetchWithTimeout(url, options, timeoutMs);
  const contentType = response.headers.get('content-type') || '';
  let data: Record<string, unknown> | string;
  if (contentType.includes('application/json')) {
    data = (await response.json()) as Record<string, unknown>;
  } else {
    data = await response.text();
  }
  return { status: response.status, data };
};

const getCameraUrl = (input: ToolInput): string | undefined => {
  const explicit = parseString(input.cameraUrl) || getEnv('BAMBU_CAMERA_URL');
  if (explicit) return explicit;

  return undefined;
};

const listPrinters = async (input: ToolInput): Promise<PrinterRecord[]> => {
  const printers: PrinterRecord[] = [];
  const useSystem = input.useSystemPrinters ?? true;

  if (useSystem) {
    const response = await runTool({
      toolName: 'p1_printers',
      args: { action: 'list_printers', includeOffline: input.includeOffline ?? false },
      reason: 'List system printers for Bambu tool',
    });
    const result = unwrapToolResult(response) || {};
    const systemPrinters = Array.isArray(result.printers) ? result.printers : [];
    for (const printer of systemPrinters) {
      printers.push({
        id: printer.id,
        name: printer.name,
        model: printer.driver,
        source: 'system',
        status: printer.status,
        online: printer.online,
        data: printer,
      });
    }
  }

  const configured = input.configuredPrinters || parseEnvPrinters();
  if (configured.length) {
    for (const entry of configured) {
      printers.push({
        ...entry,
        source: entry.source || 'bambu',
      });
    }
  }

  const printerHost = parseString(input.printerHost) || getEnv('BAMBU_PRINTER_HOST');
  if (printerHost && !printers.some(printer => printer.host === printerHost)) {
    printers.push({
      id: input.printerId,
      name: 'Bambu A1',
      host: printerHost,
      serial: input.serial || getEnv('BAMBU_PRINTER_SERIAL'),
      source: 'bambu',
    });
  }

  return printers;
};

const getStatus = async (input: ToolInput): Promise<{
  status: Record<string, unknown> | string;
  request: ToolOutput['request'];
}> => {
  const statusUrl =
    parseString(input.statusUrl) ||
    getEnv('BAMBU_STATUS_URL');
  if (!statusUrl) {
    throw new Error('statusUrl is required for get_status. Provide statusUrl or BAMBU_STATUS_URL.');
  }

  const accessToken = parseString(input.accessToken) || getEnv('BAMBU_ACCESS_TOKEN');
  const headers = buildHeaders(
    parseRecord(input.statusHeaders) || parseRecord(input.headers),
    accessToken
  );
  const body = input.statusBody ? JSON.stringify(input.statusBody) : undefined;
  const method = body ? 'POST' : 'GET';
  if (body) {
    headers['Content-Type'] = 'application/json';
  }

  const timeoutMs = input.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const response = await fetchJsonOrText(statusUrl, { method, headers, body }, timeoutMs);
  return {
    status: response.data,
    request: { url: statusUrl, method, status: response.status },
  };
};

const getCameraSnapshot = async (input: ToolInput): Promise<{
  path: string;
  request: ToolOutput['request'];
}> => {
  const snapshotUrl =
    parseString(input.cameraSnapshotUrl) ||
    getEnv('BAMBU_CAMERA_SNAPSHOT_URL');
  if (!snapshotUrl) {
    throw new Error('cameraSnapshotUrl is required for get_camera_snapshot.');
  }

  const accessToken = parseString(input.accessToken) || getEnv('BAMBU_ACCESS_TOKEN');
  const headers = buildHeaders(
    parseRecord(input.cameraHeaders) || parseRecord(input.headers),
    accessToken
  );
  const timeoutMs = input.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const response = await fetchWithTimeout(snapshotUrl, { method: 'GET', headers }, timeoutMs);
  const buffer = Buffer.from(await response.arrayBuffer());

  const targetPath = path.join(
    os.tmpdir(),
    `bambu-camera-${Date.now().toString(36)}.jpg`
  );
  fs.writeFileSync(targetPath, buffer);

  return {
    path: targetPath,
    request: { url: snapshotUrl, method: 'GET', status: response.status },
  };
};

const openCamera = async (input: ToolInput): Promise<{ url: string; data?: Record<string, unknown> } > => {
  const cameraUrl = getCameraUrl(input);
  if (!cameraUrl) {
    throw new Error('cameraUrl is required for open_camera.');
  }

  if (!cameraUrl.startsWith('http://') && !cameraUrl.startsWith('https://')) {
    return { url: cameraUrl, data: { note: 'Camera URL is not HTTP; open it with your preferred viewer.' } };
  }

  const response = await runTool({
    toolName: 'p1_browser',
    args: { action: 'navigate', url: cameraUrl },
    reason: 'Open Bambu camera feed in browser',
  });
  const result = unwrapToolResult(response) || {};
  return { url: cameraUrl, data: result };
};

const sendPrint = async (input: ToolInput): Promise<{
  job: Record<string, unknown> | string;
  request?: ToolOutput['request'];
}> => {
  const filePath = parseString(input.filePath);
  if (!filePath) {
    throw new Error('filePath is required for send_print.');
  }

  const submitUrl = parseString(input.submitUrl) || getEnv('BAMBU_SUBMIT_URL');
  if (submitUrl) {
    const accessToken = parseString(input.accessToken) || getEnv('BAMBU_ACCESS_TOKEN');
    const headers = buildHeaders(
      parseRecord(input.submitHeaders) || parseRecord(input.headers),
      accessToken
    );
    const timeoutMs = input.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const submitMode = input.submitMode || 'multipart';

    let method = 'POST';
    let body: BodyInit | undefined;

    if (submitMode === 'json') {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify({
        filePath,
        ...(input.submitBody || {}),
      });
    } else if (submitMode === 'raw') {
      const buffer = fs.readFileSync(filePath);
      body = buffer;
    } else {
      const form = new FormData();
      const buffer = fs.readFileSync(filePath);
      const filename = input.fileName || path.basename(filePath);
      const blob = new Blob([buffer]);
      form.append(input.fileField || 'file', blob, filename);
      if (input.submitBody) {
        form.append('payload', JSON.stringify(input.submitBody));
      }
      body = form;
    }

    const response = await fetchJsonOrText(submitUrl, { method, headers, body }, timeoutMs);
    return {
      job: response.data,
      request: { url: submitUrl, method, status: response.status },
    };
  }

  const printerId = parseString(input.printerId);
  const result = await runTool({
    toolName: 'p1_printers',
    args: {
      action: 'print',
      printerId,
      filePath,
    },
    reason: 'Send print job via system printer services',
  });
  return { job: unwrapToolResult(result) || {} };
};

const run = async (): Promise<ToolOutput> => {
  const rawInput = resolveToolInput();
  const input: ToolInput = {
    action: rawInput.action as BambuAction,
    printerId: parseString(rawInput.printerId),
    printerHost: parseString(rawInput.printerHost),
    serial: parseString(rawInput.serial),
    accessToken: parseString(rawInput.accessToken),
    cameraUrl: parseString(rawInput.cameraUrl),
    cameraSnapshotUrl: parseString(rawInput.cameraSnapshotUrl),
    statusUrl: parseString(rawInput.statusUrl),
    submitUrl: parseString(rawInput.submitUrl),
    listUrl: parseString(rawInput.listUrl),
    headers: parseRecord(rawInput.headers),
    statusHeaders: parseRecord(rawInput.statusHeaders),
    submitHeaders: parseRecord(rawInput.submitHeaders),
    cameraHeaders: parseRecord(rawInput.cameraHeaders),
    statusBody: rawInput.statusBody as Record<string, unknown> | undefined,
    submitBody: rawInput.submitBody as Record<string, unknown> | undefined,
    submitMode: rawInput.submitMode as ToolInput['submitMode'],
    filePath: parseString(rawInput.filePath),
    fileField: parseString(rawInput.fileField),
    fileName: parseString(rawInput.fileName),
    useSystemPrinters: parseBoolean(rawInput.useSystemPrinters) ?? true,
    includeOffline: parseBoolean(rawInput.includeOffline) ?? false,
    openInBrowser: parseBoolean(rawInput.openInBrowser) ?? true,
    timeoutMs: typeof rawInput.timeoutMs === 'number' ? rawInput.timeoutMs : DEFAULT_TIMEOUT_MS,
    configuredPrinters: parsePrinters(rawInput.configuredPrinters),
  };

  const action = input.action || 'list_printers';

  try {
    if (action === 'list_printers') {
      const printers = await listPrinters(input);
      return { success: true, action, printers };
    }

    if (action === 'get_status') {
      const status = await getStatus(input);
      return { success: true, action, status: status.status, request: status.request };
    }

    if (action === 'get_camera_url') {
      const cameraUrl = getCameraUrl(input);
      if (!cameraUrl) {
        throw new Error('cameraUrl is required for get_camera_url.');
      }
      return { success: true, action, cameraUrl };
    }

    if (action === 'open_camera') {
      const camera = await openCamera(input);
      return { success: true, action, cameraUrl: camera.url, data: camera.data };
    }

    if (action === 'get_camera_snapshot') {
      const snapshot = await getCameraSnapshot(input);
      return {
        success: true,
        action,
        cameraSnapshotPath: snapshot.path,
        request: snapshot.request,
      };
    }

    if (action === 'send_print') {
      const job = await sendPrint(input);
      return { success: true, action, job: job.job, request: job.request };
    }

    return {
      success: false,
      action,
      error: `Unsupported action: ${action}`,
    };
  } catch (error) {
    return {
      success: false,
      action,
      error: error instanceof Error ? error.message : String(error),
    };
  }
};

run()
  .then(result => {
    console.log(JSON.stringify(result, null, 2));
    process.exit(result.success ? 0 : 1);
  })
  .catch(error => {
    console.error(error);
    console.log(
      JSON.stringify({
        success: false,
        action: 'list_printers',
        error: error instanceof Error ? error.message : String(error),
      })
    );
    process.exit(1);
  });

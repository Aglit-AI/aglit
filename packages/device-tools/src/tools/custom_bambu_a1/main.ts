#!/usr/bin/env -S node --experimental-strip-types
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { resolveToolInput } from './shared/args';
import { runTool, unwrapToolResult } from './shared/runtime';

type BambuAction =
  | 'list_printers'
  | 'get_status'
  | 'light_on'
  | 'light_off'
  | 'pause_print'
  | 'resume_print'
  | 'stop_print'
  | 'get_camera_url'
  | 'open_camera'
  | 'get_camera_snapshot'
  | 'emit_live_stream'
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
  accessCode?: string;
  cameraUrl?: string;
  cameraSnapshotUrl?: string;
  streamId?: string;
  streamType?: string;
  streamStatus?: 'running' | 'ended' | 'error';
  agentId?: string;
  sessionId?: string;
  appId?: string;
  appName?: string;
  windowId?: string;
  windowName?: string;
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
  plateNumber?: number;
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
  stream?: Record<string, unknown>;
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
const DEFAULT_MQTT_READY_MS = 1500;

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

const resolveAccessCode = (input: ToolInput): string | undefined =>
  parseString(input.accessCode) ||
  parseString(input.accessToken) ||
  getEnv('BAMBU_ACCESS_CODE') ||
  getEnv('BAMBU_ACCESS_TOKEN');

const resolvePrinterHost = (input: ToolInput): string | undefined =>
  parseString(input.printerHost) || getEnv('BAMBU_PRINTER_HOST');

const resolveSerial = (input: ToolInput): string | undefined =>
  parseString(input.serial) || getEnv('BAMBU_PRINTER_SERIAL');

const resolvePythonBinary = (): string => {
  const envPython = getEnv('BAMBU_PYTHON');
  if (envPython) return envPython;

  const repoPython = path.join(process.cwd(), '.venv-bambu', 'bin', 'python');
  if (fs.existsSync(repoPython)) return repoPython;

  return 'python3';
};

const runBambuPython = async (
  payload: Record<string, unknown>,
  timeoutMs: number
): Promise<Record<string, unknown>> => {
  const pythonBin = resolvePythonBinary();
  const script = `
import json
import sys
import time

try:
    import bambulabs_api as bl
except Exception as exc:
    print(json.dumps({"success": False, "error": f"bambulabs_api not available: {exc}"}))
    sys.exit(1)

data = json.load(sys.stdin)
ip = data.get("host")
serial = data.get("serial")
access = data.get("accessCode")
action = data.get("action")
args = data.get("args") or {}
if not ip or not serial or not access:
    print(json.dumps({"success": False, "error": "Missing host/serial/accessCode"}))
    sys.exit(1)

printer = bl.Printer(ip, access, serial)
result = {"success": True, "action": action}

try:
    printer.mqtt_start()
    time.sleep(${DEFAULT_MQTT_READY_MS} / 1000.0)

    if action == "get_status":
        result["status"] = str(printer.get_state())
        result["percentage"] = printer.get_percentage()
        result["timeRemaining"] = printer.get_time()
    elif action == "light_on":
        result["success"] = bool(printer.turn_light_on())
    elif action == "light_off":
        result["success"] = bool(printer.turn_light_off())
    elif action == "pause_print":
        result["success"] = bool(printer.pause_print())
    elif action == "resume_print":
        result["success"] = bool(printer.resume_print())
    elif action == "stop_print":
        result["success"] = bool(printer.stop_print())
    elif action == "send_print":
        file_path = args.get("filePath")
        if not file_path:
            raise RuntimeError("send_print requires filePath")
        filename = args.get("fileName") or file_path.split("/")[-1]
        plate = args.get("plateNumber") or 1
        with open(file_path, "rb") as f:
            printer.upload_file(f, filename)
        result["success"] = bool(printer.start_print(filename, plate_number=plate))
    else:
        raise RuntimeError(f"Unsupported LAN action: {action}")
except Exception as exc:
    result = {"success": False, "action": action, "error": str(exc)}
finally:
    try:
        printer.mqtt_stop()
    except Exception:
        pass

print(json.dumps(result))
`;

  return await new Promise((resolve, reject) => {
    const child = spawn(pythonBin, ['-c', script], { stdio: ['pipe', 'pipe', 'pipe'] });
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error('Bambu LAN command timed out.'));
    }, timeoutMs);

    let stdout = '';
    let stderr = '';
    child.stdout.on('data', chunk => {
      stdout += chunk.toString();
    });
    child.stderr.on('data', chunk => {
      stderr += chunk.toString();
    });
    child.on('close', () => {
      clearTimeout(timer);
      try {
        const parsed = JSON.parse(stdout.trim() || '{}');
        if (!parsed.success && stderr) {
          parsed.error = `${parsed.error || 'Unknown error'}\n${stderr}`;
        }
        resolve(parsed);
      } catch (error) {
        reject(new Error(`Failed to parse bambu LAN output: ${stdout || stderr}`));
      }
    });
    child.on('error', error => {
      clearTimeout(timer);
      reject(error);
    });
    child.stdin.write(JSON.stringify(payload));
    child.stdin.end();
  });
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

  const listUrl =
    parseString(input.listUrl) ||
    getEnv('BAMBU_LIST_URL');
  if (listUrl) {
    const accessToken = parseString(input.accessToken) || getEnv('BAMBU_ACCESS_TOKEN');
    const headers = buildHeaders(
      parseRecord(input.headers),
      accessToken
    );
    const timeoutMs = input.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const response = await fetchJsonOrText(listUrl, { method: 'GET', headers }, timeoutMs);
    const items = Array.isArray(response.data)
      ? response.data
      : Array.isArray((response.data as Record<string, unknown>)?.printers)
      ? ((response.data as Record<string, unknown>).printers as unknown[])
      : [];
    for (const entry of items) {
      if (entry && typeof entry === 'object') {
        printers.push({
          ...(entry as PrinterRecord),
          source: (entry as PrinterRecord).source || 'bambu',
        });
      }
    }
  }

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

  const printerHost = resolvePrinterHost(input);
  if (printerHost && !printers.some(printer => printer.host === printerHost)) {
    printers.push({
      id: input.printerId,
      name: 'Bambu A1',
      host: printerHost,
      serial: resolveSerial(input),
      source: 'bambu',
    });
  }

  return printers;
};

const getStatus = async (input: ToolInput): Promise<{
  status: Record<string, unknown> | string;
  request: ToolOutput['request'];
}> => {
  const host = resolvePrinterHost(input);
  const serial = resolveSerial(input);
  const accessCode = resolveAccessCode(input);
  if (host && serial && accessCode) {
    const timeoutMs = input.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const result = await runBambuPython(
      { action: 'get_status', host, serial, accessCode },
      timeoutMs
    );
    return {
      status: result,
      request: { url: host, method: 'MQTT' },
    };
  }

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

const inferImageFormat = (contentType: string | null): 'jpeg' | 'png' => {
  if (contentType && contentType.includes('png')) {
    return 'png';
  }
  return 'jpeg';
};

const getCameraSnapshotData = async (input: ToolInput): Promise<{
  buffer: Buffer;
  format: 'jpeg' | 'png';
  request: ToolOutput['request'];
}> => {
  const snapshotUrl =
    parseString(input.cameraSnapshotUrl) ||
    getEnv('BAMBU_CAMERA_SNAPSHOT_URL');
  if (!snapshotUrl) {
    throw new Error('cameraSnapshotUrl is required for camera snapshot requests.');
  }

  const accessToken = parseString(input.accessToken) || getEnv('BAMBU_ACCESS_TOKEN');
  const headers = buildHeaders(
    parseRecord(input.cameraHeaders) || parseRecord(input.headers),
    accessToken
  );
  const timeoutMs = input.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const response = await fetchWithTimeout(snapshotUrl, { method: 'GET', headers }, timeoutMs);
  const buffer = Buffer.from(await response.arrayBuffer());
  const format = inferImageFormat(response.headers.get('content-type'));

  return {
    buffer,
    format,
    request: { url: snapshotUrl, method: 'GET', status: response.status },
  };
};

const getCameraSnapshot = async (input: ToolInput): Promise<{
  path: string;
  request: ToolOutput['request'];
}> => {
  const snapshot = await getCameraSnapshotData(input);
  const extension = snapshot.format === 'png' ? 'png' : 'jpg';
  const targetPath = path.join(
    os.tmpdir(),
    `bambu-camera-${Date.now().toString(36)}.${extension}`
  );
  fs.writeFileSync(targetPath, snapshot.buffer);

  return {
    path: targetPath,
    request: snapshot.request,
  };
};

const openCamera = async (input: ToolInput): Promise<{ url: string; data?: Record<string, unknown> } > => {
  const cameraUrl = getCameraUrl(input);
  if (!cameraUrl) {
    throw new Error('cameraUrl is required for open_camera.');
  }

  if (input.openInBrowser === false) {
    return { url: cameraUrl, data: { note: 'openInBrowser disabled.' } };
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

const emitLiveStream = async (input: ToolInput): Promise<{
  stream: Record<string, unknown>;
  request: ToolOutput['request'];
}> => {
  const snapshot = await getCameraSnapshotData(input);
  const appId = parseString(input.appId) || 'custom_bambu_a1';
  const appName = parseString(input.appName) || 'Bambu A1';
  const windowId =
    parseString(input.windowId) ||
    `bambu-${resolveSerial(input) || 'a1'}-${Date.now().toString(36)}-${Math.random()
      .toString(16)
      .slice(2, 8)}`;
  const windowName = parseString(input.windowName) || `${appName} Camera`;
  const streamId = parseString(input.streamId);
  const streamType = parseString(input.streamType);
  const status = parseString(input.streamStatus) as 'running' | 'ended' | 'error' | undefined;
  const agentId = parseString(input.agentId);
  const sessionId = parseString(input.sessionId);

  const response = await runTool({
    toolName: 'p1_system_emit_live_stream',
    args: {
      appId,
      appName,
      windowId,
      windowName,
      streamId,
      streamType,
      status,
      frameBase64: snapshot.buffer.toString('base64'),
      frameFormat: snapshot.format,
    },
    reason: 'Emit Bambu live stream frame',
    agentId,
    sessionId,
  });

  const result = unwrapToolResult(response) || {};
  return { stream: result, request: snapshot.request };
};

const sendPrint = async (input: ToolInput): Promise<{
  job: Record<string, unknown> | string;
  request?: ToolOutput['request'];
}> => {
  const filePath = parseString(input.filePath);
  if (!filePath) {
    throw new Error('filePath is required for send_print.');
  }

  const host = resolvePrinterHost(input);
  const serial = resolveSerial(input);
  const accessCode = resolveAccessCode(input);
  if (host && serial && accessCode) {
    const timeoutMs = input.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const result = await runBambuPython(
      {
        action: 'send_print',
        host,
        serial,
        accessCode,
        args: {
          filePath,
          fileName: input.fileName,
          plateNumber: input.plateNumber,
        },
      },
      timeoutMs
    );
    return {
      job: result,
      request: { url: host, method: 'MQTT' },
    };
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
    accessCode: parseString(rawInput.accessCode),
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
    plateNumber: typeof rawInput.plateNumber === 'number' ? rawInput.plateNumber : undefined,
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

    if (action === 'light_on' || action === 'light_off' || action === 'pause_print' || action === 'resume_print' || action === 'stop_print') {
      const host = resolvePrinterHost(input);
      const serial = resolveSerial(input);
      const accessCode = resolveAccessCode(input);
      if (!host || !serial || !accessCode) {
        throw new Error('printerHost, serial, and accessCode are required for LAN control.');
      }
      const timeoutMs = input.timeoutMs ?? DEFAULT_TIMEOUT_MS;
      const result = await runBambuPython(
        { action, host, serial, accessCode },
        timeoutMs
      );
      return { success: Boolean(result.success), action, data: result };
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

    if (action === 'emit_live_stream') {
      const emitted = await emitLiveStream(input);
      return {
        success: true,
        action,
        stream: emitted.stream,
        request: emitted.request,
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

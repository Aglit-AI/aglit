#!/usr/bin/env -S node --experimental-strip-types
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { resolveToolInput } from './shared/args';
import { runTool, unwrapToolResult } from './shared/runtime';
import { runListPrintersAction } from './actions/list-printers';
import { runGetStatusAction } from './actions/get-status';
import { runLightOnAction } from './actions/light-on';
import { runLightOffAction } from './actions/light-off';
import { runPausePrintAction } from './actions/pause-print';
import { runResumePrintAction } from './actions/resume-print';
import { runStopPrintAction } from './actions/stop-print';
import { runGetCameraUrlAction } from './actions/get-camera-url';
import { runOpenCameraAction } from './actions/open-camera';
import { runGetCameraSnapshotAction } from './actions/get-camera-snapshot';
import { runEmitLiveStreamAction } from './actions/emit-live-stream';
import { runSendPrintAction } from './actions/send-print';
import { runImageToStampAction } from './actions/image-to-stamp';

// ESM-compatible __dirname
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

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
  | 'send_print'
  | 'image_to_stamp';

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
  // image_to_stamp parameters
  imagePath?: string;
  outputPath?: string;
  stampDiameter?: number;
  reliefHeight?: number;
  bodyHeight?: number;
  openInApp?: boolean;
  cropHint?: string;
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
  // image_to_stamp outputs
  outputPath?: string;
  designPreviewPath?: string;
  stampDiameter?: number;
  warnings?: string[];
};

const DEFAULT_TIMEOUT_MS = 25000;
const DEFAULT_MQTT_READY_MS = 1500;

const parseString = (value: unknown): string | undefined => {
  // Handle numbers by converting to string (CLI args parser converts numeric strings to numbers)
  if (typeof value === 'number') {
    return String(value);
  }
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

  // Try multiple locations for the venv
  // Tool is at: packages/default-workspace/src/tools/device-tools/tools/custom_bambu
  // Venv is at: .venv-bambu (5 levels up from tool directory)
  const candidates = [
    // Relative to current working directory (monorepo root when running dev)
    path.join(process.cwd(), '.venv-bambu', 'bin', 'python'),
    // Relative to tool directory - 5 levels up to monorepo root
    path.resolve(__dirname, '..', '..', '..', '..', '..', '.venv-bambu', 'bin', 'python'),
    // Also try from cwd if it's the tool directory itself
    path.resolve(process.cwd(), '..', '..', '..', '..', '..', '.venv-bambu', 'bin', 'python'),
    // Common user locations
    path.join(os.homedir(), '.venv-bambu', 'bin', 'python'),
    path.join(os.homedir(), 'Projects', 'aglit-ai', '.venv-bambu', 'bin', 'python'),
  ];

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }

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
): Promise<{ status: number; data: Record<string, unknown> | string }> => {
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

/**
 * Gets a JPEG frame from A1/P1 printer camera using the bambu-lab-cloud-api library.
 * This is the proper method for A1/P1 series which use JPEG streaming on port 6000,
 * not RTSP like X1 series.
 */
const getJpegFrameViaPython = async (
  host: string,
  accessCode: string,
  timeoutMs: number
): Promise<Buffer> => {
  const pythonBin = resolvePythonBinary();
  const script = `
import json
import sys

try:
    from bambulab import JPEGFrameStream
except ImportError:
    try:
        from bambu_lab_cloud_api import JPEGFrameStream
    except ImportError:
        print(json.dumps({"success": False, "error": "bambu-lab-cloud-api not installed. Run: pip install bambu-lab-cloud-api"}))
        sys.exit(1)

import base64

data = json.load(sys.stdin)
host = data.get("host")
access_code = data.get("accessCode")

if not host or not access_code:
    print(json.dumps({"success": False, "error": "Missing host or accessCode"}))
    sys.exit(1)

try:
    with JPEGFrameStream(host, access_code) as stream:
        frame = stream.get_frame()
        if frame:
            frame_b64 = base64.b64encode(frame).decode('utf-8')
            print(json.dumps({"success": True, "frame": frame_b64}))
        else:
            print(json.dumps({"success": False, "error": "No frame received from camera"}))
except Exception as e:
    print(json.dumps({"success": False, "error": str(e)}))
`;

  return await new Promise((resolve, reject) => {
    const child = spawn(pythonBin, ['-c', script], { stdio: ['pipe', 'pipe', 'pipe'] });
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error('Camera frame capture timed out.'));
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
        const result = JSON.parse(stdout.trim() || '{}');
        if (!result.success) {
          reject(new Error(result.error || stderr || 'Unknown camera error'));
          return;
        }
        const frameBuffer = Buffer.from(result.frame, 'base64');
        resolve(frameBuffer);
      } catch (error) {
        reject(new Error(`Failed to parse camera output: ${stdout || stderr}`));
      }
    });
    child.on('error', error => {
      clearTimeout(timer);
      reject(error);
    });
    child.stdin.write(JSON.stringify({ host, accessCode: accessCode }));
    child.stdin.end();
  });
};

const listPrinters = async (input: ToolInput): Promise<PrinterRecord[]> => {
  const printers: PrinterRecord[] = [];
  const useSystem = input.useSystemPrinters ?? true;

  const listUrl = parseString(input.listUrl) || getEnv('BAMBU_LIST_URL');
  if (listUrl) {
    const accessToken = parseString(input.accessToken) || getEnv('BAMBU_ACCESS_TOKEN');
    const headers = buildHeaders(parseRecord(input.headers), accessToken);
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
    try {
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
    } catch (error) {
      // p1_printers may not be available in all contexts (e.g., CLI, MCP)
      // Continue with other printer sources
      console.error(
        '[custom_bambu] p1_printers not available:',
        error instanceof Error ? error.message : String(error)
      );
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

const getStatus = async (
  input: ToolInput
): Promise<{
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

  const statusUrl = parseString(input.statusUrl) || getEnv('BAMBU_STATUS_URL');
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

const getCameraSnapshotData = async (
  input: ToolInput
): Promise<{
  buffer: Buffer;
  format: 'jpeg' | 'png';
  request: ToolOutput['request'];
}> => {
  // First, try JPEG frame streaming for A1/P1 printers (port 6000 protocol)
  const host = resolvePrinterHost(input);
  const accessCode = resolveAccessCode(input);
  const timeoutMs = input.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  if (host && accessCode) {
    try {
      const buffer = await getJpegFrameViaPython(host, accessCode, timeoutMs);
      return {
        buffer,
        format: 'jpeg',
        request: { url: `${host}:6000`, method: 'JPEGFrameStream' },
      };
    } catch (jpegError) {
      // Log and fall through to HTTP snapshot method
      console.error(
        '[custom_bambu] JPEG frame streaming failed, trying HTTP snapshot:',
        jpegError instanceof Error ? jpegError.message : String(jpegError)
      );
    }
  }

  // Fall back to HTTP snapshot URL method
  const snapshotUrl = parseString(input.cameraSnapshotUrl) || getEnv('BAMBU_CAMERA_SNAPSHOT_URL');
  if (!snapshotUrl) {
    throw new Error(
      'Camera snapshot failed. For A1/P1 printers, ensure: (1) LAN Mode Liveview is enabled in printer settings, ' +
        '(2) bambu-lab-cloud-api Python package is installed (pip install bambu-lab-cloud-api), ' +
        '(3) printerHost and accessCode are provided. ' +
        'Alternatively, provide cameraSnapshotUrl for HTTP-based snapshots.'
    );
  }

  const accessToken = parseString(input.accessToken) || getEnv('BAMBU_ACCESS_TOKEN');
  const headers = buildHeaders(
    parseRecord(input.cameraHeaders) || parseRecord(input.headers),
    accessToken
  );
  const response = await fetchWithTimeout(snapshotUrl, { method: 'GET', headers }, timeoutMs);
  const buffer = Buffer.from(await response.arrayBuffer());
  const format = inferImageFormat(response.headers.get('content-type'));

  return {
    buffer,
    format,
    request: { url: snapshotUrl, method: 'GET', status: response.status },
  };
};

const getCameraSnapshot = async (
  input: ToolInput
): Promise<{
  path: string;
  request: ToolOutput['request'];
}> => {
  const snapshot = await getCameraSnapshotData(input);
  const extension = snapshot.format === 'png' ? 'png' : 'jpg';
  const targetPath = path.join(os.tmpdir(), `bambu-camera-${Date.now().toString(36)}.${extension}`);
  fs.writeFileSync(targetPath, snapshot.buffer);

  return {
    path: targetPath,
    request: snapshot.request,
  };
};

const openCamera = async (
  input: ToolInput
): Promise<{ url: string; data?: Record<string, unknown> }> => {
  const cameraUrl = getCameraUrl(input);
  if (!cameraUrl) {
    throw new Error('cameraUrl is required for open_camera.');
  }

  if (input.openInBrowser === false) {
    return { url: cameraUrl, data: { note: 'openInBrowser disabled.' } };
  }

  if (!cameraUrl.startsWith('http://') && !cameraUrl.startsWith('https://')) {
    return {
      url: cameraUrl,
      data: { note: 'Camera URL is not HTTP; open it with your preferred viewer.' },
    };
  }

  const response = await runTool({
    toolName: 'p1_browser',
    args: { action: 'navigate', url: cameraUrl },
    reason: 'Open Bambu camera feed in browser',
  });
  const result = unwrapToolResult(response) || {};
  return { url: cameraUrl, data: result };
};

const emitLiveStream = async (
  input: ToolInput
): Promise<{
  stream: Record<string, unknown>;
  request: ToolOutput['request'];
}> => {
  const snapshot = await getCameraSnapshotData(input);
  const appId = parseString(input.appId) || 'custom_bambu';
  const appName = parseString(input.appName) || 'Bambu Printer';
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
    toolName: 'p1_system',
    args: {
      action: 'emit_live_stream',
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

const BAMBU_STUDIO_APP_ID = 'com.bambulab.bambu-studio';
const MIN_TEXT_DIAMETER_MM = 50;

type StampResult = {
  outputPath: string;
  designPreviewPath: string;
  stampDiameter: number;
  warnings: string[];
};

const imageToStamp = async (input: ToolInput): Promise<StampResult> => {
  const imagePath = parseString(input.imagePath);
  if (!imagePath) {
    throw new Error('imagePath is required for image_to_stamp.');
  }
  if (!fs.existsSync(imagePath)) {
    throw new Error(`Image file not found: ${imagePath}`);
  }

  const stampDiameter = input.stampDiameter ?? 50;
  const reliefHeight = input.reliefHeight ?? 2.5;
  const bodyHeight = input.bodyHeight ?? 15;
  const openInApp = input.openInApp ?? true;
  const cropHint = parseString(input.cropHint);

  // Determine output path
  let outputPath = parseString(input.outputPath);
  if (!outputPath) {
    const baseName = path.basename(imagePath, path.extname(imagePath));
    outputPath = path.join(os.tmpdir(), `${baseName}_stamp_${stampDiameter}mm.stl`);
  }
  const designPreviewPath = outputPath.replace(/\.stl$/i, '_design.png');

  const warnings: string[] = [];

  // Warn about text legibility if diameter is small
  if (stampDiameter < MIN_TEXT_DIAMETER_MM) {
    warnings.push(
      `Stamp diameter (${stampDiameter}mm) is below ${MIN_TEXT_DIAMETER_MM}mm. Text may not be legible. Consider using a larger diameter.`
    );
  }

  // Use vision analysis to detect the design region if cropHint provided
  let cropParams = '';
  if (cropHint) {
    try {
      const visionResponse = await runTool({
        toolName: 'p1_desktop',
        args: {
          action: 'analyze_image',
          imagePath,
          prompt: `Find the region containing "${cropHint}". Return the bounding box as JSON with keys: left, top, right, bottom (as percentages 0-1 of image dimensions). Only return the JSON, nothing else.`,
        },
        reason: 'Analyze image to find stamp design region',
      });
      const visionResult = unwrapToolResult(visionResponse);
      if (visionResult?.text) {
        try {
          const match = visionResult.text.match(/\{[^}]+\}/);
          if (match) {
            const bbox = JSON.parse(match[0]);
            if (
              bbox.left !== undefined &&
              bbox.top !== undefined &&
              bbox.right !== undefined &&
              bbox.bottom !== undefined
            ) {
              cropParams = `--crop-left ${bbox.left} --crop-top ${bbox.top} --crop-right ${bbox.right} --crop-bottom ${bbox.bottom}`;
            }
          }
        } catch {
          warnings.push('Vision analysis returned invalid bounding box, using full image.');
        }
      }
    } catch (err) {
      warnings.push(
        `Vision analysis failed: ${err instanceof Error ? err.message : String(err)}. Using full image.`
      );
    }
  }

  // Python script for stamp generation
  // Uses polar coordinates for guaranteed watertight mesh
  // Flips model so flat side is on bed for proper adhesion
  const pythonScript = `
import numpy as np
from PIL import Image, ImageOps, ImageEnhance, ImageFilter, ImageDraw
import trimesh
from scipy import ndimage
from scipy.ndimage import gaussian_filter
import sys
import json
import argparse

def create_stamp(image_path, output_path, stamp_diameter_mm, body_height_mm, relief_height_mm,
                 crop_left=None, crop_top=None, crop_right=None, crop_bottom=None,
                 n_radial=100, n_angular=200):
    resolution = 800
    center = resolution // 2
    stamp_radius = resolution // 2 - 25

    orig = Image.open(image_path).convert('RGB')
    w, h = orig.size

    # Apply crop if specified (as percentages)
    if crop_left is not None and crop_top is not None and crop_right is not None and crop_bottom is not None:
        cl = int(w * crop_left)
        ct = int(h * crop_top)
        cr = int(w * crop_right)
        cb = int(h * crop_bottom)
        stamp_crop = orig.crop((cl, ct, cr, cb))
    else:
        # Default: use entire image
        stamp_crop = orig

    crop_w, crop_h = stamp_crop.size
    size = min(crop_w, crop_h)
    stamp_square = stamp_crop.crop(((crop_w-size)//2, (crop_h-size)//2, (crop_w+size)//2, (crop_h+size)//2))

    stamp_img = stamp_square.resize((resolution, resolution), Image.Resampling.LANCZOS)
    stamp_gray = stamp_img.convert('L')

    # Auto-center based on edge detection
    edges = stamp_gray.filter(ImageFilter.FIND_EDGES)
    edge_array = np.array(edges)
    y_coords, x_coords = np.where(edge_array > 25)
    if len(x_coords) > 100:
        cx, cy = int(np.median(x_coords)), int(np.median(y_coords))
        from PIL import ImageChops
        stamp_gray = ImageChops.offset(stamp_gray, resolution//2 - cx, resolution//2 - cy)

    stamp_inv = ImageOps.invert(stamp_gray)
    enhancer = ImageEnhance.Contrast(stamp_inv)
    stamp_contrast = enhancer.enhance(2.5)
    stamp_auto = ImageOps.autocontrast(stamp_contrast, cutoff=5)
    stamp_final = ImageOps.invert(stamp_auto)

    # Smooth edges with Gaussian blur
    stamp_smooth = stamp_final.filter(ImageFilter.GaussianBlur(radius=1.5))
    enhancer2 = ImageEnhance.Contrast(stamp_smooth)
    stamp_smooth = enhancer2.enhance(1.3)

    # Circular mask
    mask = Image.new('L', (resolution, resolution), 0)
    mask_draw = ImageDraw.Draw(mask)
    mask_draw.ellipse([25, 25, resolution-25, resolution-25], fill=255)

    clean = Image.new('L', (resolution, resolution), 255)
    clean.paste(stamp_smooth, mask=mask)

    design_path = output_path.replace('.stl', '_design.png')
    clean.save(design_path)

    img_array = np.array(clean, dtype=np.float32) / 255.0
    img_array = 1.0 - img_array
    img_array = np.fliplr(img_array)  # Mirror for stamp

    # Smooth heightmap
    img_array = gaussian_filter(img_array, sigma=1.5)

    y_grid, x_grid = np.ogrid[:resolution, :resolution]
    dist = np.sqrt((x_grid - center)**2 + (y_grid - center)**2)
    img_array = img_array * (dist <= stamp_radius)
    img_array = (img_array - img_array.min()) / (img_array.max() - img_array.min() + 1e-8)

    radius = stamp_diameter_mm / 2

    def sample_height(r_norm, theta):
        px = center + r_norm * stamp_radius * np.cos(theta)
        py = center + r_norm * stamp_radius * np.sin(theta)
        return ndimage.map_coordinates(img_array, [[np.clip(py,0,resolution-1)], [np.clip(px,0,resolution-1)]], order=1)[0]

    verts, tris = [], []

    # TOP surface (will be on bed when flipped)
    verts.append([0, 0, body_height_mm])
    top_rings = []
    for ri in range(n_radial):
        r = radius * (ri + 1) / n_radial
        ring = [len(verts) + ai for ai in range(n_angular)]
        for ai in range(n_angular):
            theta = 2 * np.pi * ai / n_angular
            verts.append([r * np.cos(theta), r * np.sin(theta), body_height_mm])
        top_rings.append(ring)

    for ai in range(n_angular):
        tris.append([0, top_rings[0][ai], top_rings[0][(ai+1) % n_angular]])
    for ri in range(n_radial - 1):
        for ai in range(n_angular):
            i1, i2 = top_rings[ri][ai], top_rings[ri][(ai+1) % n_angular]
            o1, o2 = top_rings[ri+1][ai], top_rings[ri+1][(ai+1) % n_angular]
            tris.extend([[i1, o1, o2], [i1, o2, i2]])

    # BOTTOM surface with relief
    bot_center = len(verts)
    verts.append([0, 0, relief_height_mm * (1 - sample_height(0, 0))])
    bot_rings = []
    for ri in range(n_radial):
        r_norm = (ri + 1) / n_radial
        r = radius * r_norm
        ring = [len(verts) + ai for ai in range(n_angular)]
        for ai in range(n_angular):
            theta = 2 * np.pi * ai / n_angular
            h = sample_height(r_norm, theta)
            verts.append([r * np.cos(theta), r * np.sin(theta), relief_height_mm * (1 - h)])
        bot_rings.append(ring)

    for ai in range(n_angular):
        tris.append([bot_center, bot_rings[0][(ai+1) % n_angular], bot_rings[0][ai]])
    for ri in range(n_radial - 1):
        for ai in range(n_angular):
            i1, i2 = bot_rings[ri][ai], bot_rings[ri][(ai+1) % n_angular]
            o1, o2 = bot_rings[ri+1][ai], bot_rings[ri+1][(ai+1) % n_angular]
            tris.extend([[i1, o2, o1], [i1, i2, o2]])

    # Side wall
    for ai in range(n_angular):
        t1, t2 = top_rings[-1][ai], top_rings[-1][(ai+1) % n_angular]
        b1, b2 = bot_rings[-1][ai], bot_rings[-1][(ai+1) % n_angular]
        tris.extend([[t1, b1, b2], [t1, b2, t2]])

    mesh = trimesh.Trimesh(vertices=np.array(verts), faces=np.array(tris))
    mesh.fix_normals()

    # Flip so flat side is on bed (critical for bed adhesion)
    rotation = trimesh.transformations.rotation_matrix(np.pi, [1, 0, 0])
    mesh.apply_transform(rotation)
    mesh.vertices[:, 2] -= mesh.vertices[:, 2].min()

    mesh.export(output_path)

    return {
        'success': True,
        'outputPath': output_path,
        'designPreviewPath': design_path,
        'watertight': mesh.is_watertight,
        'diameter': stamp_diameter_mm,
        'bodyHeight': body_height_mm,
        'reliefHeight': relief_height_mm
    }

if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--image', required=True)
    parser.add_argument('--output', required=True)
    parser.add_argument('--diameter', type=float, default=50.0)
    parser.add_argument('--body-height', type=float, default=15.0)
    parser.add_argument('--relief-height', type=float, default=2.5)
    parser.add_argument('--crop-left', type=float, default=None)
    parser.add_argument('--crop-top', type=float, default=None)
    parser.add_argument('--crop-right', type=float, default=None)
    parser.add_argument('--crop-bottom', type=float, default=None)
    args = parser.parse_args()

    result = create_stamp(
        args.image, args.output, args.diameter, args.body_height, args.relief_height,
        args.crop_left, args.crop_top, args.crop_right, args.crop_bottom
    )
    print(json.dumps(result))
`;

  // Write Python script to temp file
  const scriptPath = path.join(os.tmpdir(), `stamp_gen_${Date.now()}.py`);
  fs.writeFileSync(scriptPath, pythonScript, 'utf-8');

  const pythonBin = resolvePythonBinary();
  const args = [
    scriptPath,
    '--image',
    imagePath,
    '--output',
    outputPath,
    '--diameter',
    String(stampDiameter),
    '--body-height',
    String(bodyHeight),
    '--relief-height',
    String(reliefHeight),
  ];

  // Add crop params if we got them from vision
  if (cropParams) {
    args.push(...cropParams.split(' '));
  }

  const timeoutMs = input.timeoutMs ?? 60000;

  const result = await new Promise<Record<string, unknown>>((resolve, reject) => {
    const child = spawn(pythonBin, args, { stdio: ['pipe', 'pipe', 'pipe'] });
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error('Stamp generation timed out.'));
    }, timeoutMs);

    let stdout = '';
    let stderr = '';
    child.stdout.on('data', chunk => {
      stdout += chunk.toString();
    });
    child.stderr.on('data', chunk => {
      stderr += chunk.toString();
    });
    child.on('close', code => {
      clearTimeout(timer);
      if (code !== 0) {
        reject(new Error(`Stamp generation failed: ${stderr || stdout}`));
        return;
      }
      try {
        const parsed = JSON.parse(stdout.trim());
        resolve(parsed);
      } catch {
        reject(new Error(`Failed to parse stamp output: ${stdout || stderr}`));
      }
    });
    child.on('error', err => {
      clearTimeout(timer);
      reject(err);
    });
  });

  // Clean up script
  try {
    fs.unlinkSync(scriptPath);
  } catch {
    // Ignore cleanup errors
  }

  if (!result.watertight) {
    warnings.push('Generated mesh is not watertight. May have printing issues.');
  }

  // Open in Bambu Studio if requested
  if (openInApp) {
    try {
      const { execFile } = await import('node:child_process');
      const { promisify } = await import('node:util');
      const execFileAsync = promisify(execFile);
      await execFileAsync('open', ['-a', 'Bambu Studio', outputPath]);
    } catch (err) {
      warnings.push(
        `Failed to open in Bambu Studio: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  return {
    outputPath,
    designPreviewPath,
    stampDiameter,
    warnings,
  };
};

const sendPrint = async (
  input: ToolInput
): Promise<{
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

    const method = 'POST';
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
    // image_to_stamp parameters
    imagePath: parseString(rawInput.imagePath),
    outputPath: parseString(rawInput.outputPath),
    stampDiameter: typeof rawInput.stampDiameter === 'number' ? rawInput.stampDiameter : undefined,
    reliefHeight: typeof rawInput.reliefHeight === 'number' ? rawInput.reliefHeight : undefined,
    bodyHeight: typeof rawInput.bodyHeight === 'number' ? rawInput.bodyHeight : undefined,
    openInApp: parseBoolean(rawInput.openInApp) ?? true,
    cropHint: parseString(rawInput.cropHint),
  };

  const action = input.action || 'list_printers';

  if (action === 'list_printers') await runListPrintersAction();
  if (action === 'get_status') await runGetStatusAction();
  if (action === 'light_on') await runLightOnAction();
  if (action === 'light_off') await runLightOffAction();
  if (action === 'pause_print') await runPausePrintAction();
  if (action === 'resume_print') await runResumePrintAction();
  if (action === 'stop_print') await runStopPrintAction();
  if (action === 'get_camera_url') await runGetCameraUrlAction();
  if (action === 'open_camera') await runOpenCameraAction();
  if (action === 'get_camera_snapshot') await runGetCameraSnapshotAction();
  if (action === 'emit_live_stream') await runEmitLiveStreamAction();
  if (action === 'send_print') await runSendPrintAction();
  if (action === 'image_to_stamp') await runImageToStampAction();

  try {
    if (action === 'list_printers') {
      const printers = await listPrinters(input);
      return { success: true, action, printers };
    }

    if (action === 'get_status') {
      const status = await getStatus(input);
      return { success: true, action, status: status.status, request: status.request };
    }

    if (
      action === 'light_on' ||
      action === 'light_off' ||
      action === 'pause_print' ||
      action === 'resume_print' ||
      action === 'stop_print'
    ) {
      const host = resolvePrinterHost(input);
      const serial = resolveSerial(input);
      const accessCode = resolveAccessCode(input);
      if (!host || !serial || !accessCode) {
        throw new Error('printerHost, serial, and accessCode are required for LAN control.');
      }
      const timeoutMs = input.timeoutMs ?? DEFAULT_TIMEOUT_MS;
      const result = await runBambuPython({ action, host, serial, accessCode }, timeoutMs);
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

    if (action === 'image_to_stamp') {
      const stamp = await imageToStamp(input);
      return {
        success: true,
        action,
        outputPath: stamp.outputPath,
        designPreviewPath: stamp.designPreviewPath,
        stampDiameter: stamp.stampDiameter,
        warnings: stamp.warnings.length > 0 ? stamp.warnings : undefined,
      };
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

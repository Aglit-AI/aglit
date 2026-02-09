import { randomUUID } from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { PathManager } from '../../../../utils/path-manager';

export type ComfyRunPromptResult = {
  promptId: string;
  outputPath: string;
  elapsedSec: number;
};

type ExecuteComfyPromptParams = {
  comfyRoot: string;
  port: number;
  prompt: Record<string, any>;
  outputNodeId: string;
  timeoutMs?: number;
  outputPath?: string;
  defaultOutputBaseName?: string;
};

type StageComfyImageInputParams = {
  comfyRoot: string;
  imagePath: string;
  prefix?: string;
};

type OutputAssetRef = {
  filename?: string;
  subfolder?: string;
  type?: string;
  path?: string;
};

const DEFAULT_TIMEOUT_MS = 300000;

// Serialize prompts per ComfyUI server/port. ComfyUI itself queues prompts, but
// submitting concurrently from our app tends to spike memory and can lead to
// multiple heavy jobs being in flight, especially when callers retry on
// soft-timeouts.
const promptLockTailByPort = new Map<number, Promise<void>>();

const withPromptLock = async <T>(port: number, fn: () => Promise<T>): Promise<T> => {
  const previous = (promptLockTailByPort.get(port) ?? Promise.resolve()).catch(() => {});
  let release!: () => void;
  const gate = new Promise<void>(resolve => {
    release = resolve;
  });

  const tail = previous.then(() => gate);
  promptLockTailByPort.set(port, tail);

  await previous;
  try {
    return await fn();
  } finally {
    release();
    if (promptLockTailByPort.get(port) === tail) {
      promptLockTailByPort.delete(port);
    }
  }
};

const sanitizeFileComponent = (value: string): string =>
  value.replace(/[^a-zA-Z0-9._-]+/g, '_').replace(/_+/g, '_');

const inputDir = (comfyRoot: string): string => {
  const dir = path.join(comfyRoot, 'input');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
};

const outputDir = (comfyRoot: string): string => {
  const dir = path.join(comfyRoot, 'output');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
};

const tempDir = (comfyRoot: string): string => {
  const dir = path.join(comfyRoot, 'temp');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
};

const defaultOutputDir = (): string => {
  const downloads = path.join(os.homedir(), 'Downloads');
  if (fs.existsSync(downloads)) {
    return downloads;
  }

  const fallback = path.join(PathManager.getUserDataPath(), 'output');
  fs.mkdirSync(fallback, { recursive: true });
  return fallback;
};

const resolveDestinationPath = (
  requestedPath: string | undefined,
  sourcePath: string,
  fallbackBaseName: string
): string => {
  const sourceExt = path.extname(sourcePath) || '.png';
  const safeBase = sanitizeFileComponent(fallbackBaseName || `comfy_${Date.now()}`);

  if (!requestedPath || !requestedPath.trim()) {
    const dir = defaultOutputDir();
    fs.mkdirSync(dir, { recursive: true });
    return path.join(dir, `${safeBase}${sourceExt}`);
  }

  const resolved = path.resolve(requestedPath);
  const looksLikeDir =
    resolved.endsWith(path.sep) ||
    (!path.extname(resolved) && (fs.existsSync(resolved) || !resolved.includes('.')));
  if (looksLikeDir) {
    fs.mkdirSync(resolved, { recursive: true });
    return path.join(resolved, `${safeBase}${sourceExt}`);
  }

  fs.mkdirSync(path.dirname(resolved), { recursive: true });
  return resolved;
};

const fetchJson = async (
  url: string,
  options?: RequestInit,
  timeoutMs = 10000
): Promise<Record<string, any>> => {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<Response>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Timed out fetching ${url}`)), timeoutMs);
  });

  try {
    const response = (await Promise.race([fetch(url, options), timeout])) as Response;
    if (!response.ok) {
      throw new Error(`HTTP ${response.status} for ${url}`);
    }
    return (await response.json()) as Record<string, any>;
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
  }
};

const collectAssetRefs = (value: unknown, refs: OutputAssetRef[]): void => {
  if (!value) return;

  if (Array.isArray(value)) {
    value.forEach(item => collectAssetRefs(item, refs));
    return;
  }

  if (typeof value !== 'object') {
    return;
  }

  const record = value as Record<string, unknown>;
  const filename = typeof record.filename === 'string' ? record.filename : undefined;
  const absolutePath = typeof record.path === 'string' ? record.path : undefined;
  const subfolder = typeof record.subfolder === 'string' ? record.subfolder : undefined;
  const type = typeof record.type === 'string' ? record.type : undefined;

  if (filename || absolutePath) {
    refs.push({
      filename,
      subfolder,
      type,
      path: absolutePath,
    });
  }

  Object.values(record).forEach(entry => {
    if (entry && (typeof entry === 'object' || Array.isArray(entry))) {
      collectAssetRefs(entry, refs);
    }
  });
};

const resolveGeneratedAssetPath = (
  comfyRoot: string,
  outputNode: Record<string, any> | undefined
): string => {
  if (!outputNode) {
    throw new Error('ComfyUI prompt completed without output payload.');
  }

  const refs: OutputAssetRef[] = [];
  collectAssetRefs(outputNode, refs);

  const candidates = new Set<string>();
  const comfyOutput = outputDir(comfyRoot);
  const comfyTemp = tempDir(comfyRoot);
  const comfyInput = inputDir(comfyRoot);

  for (const ref of refs) {
    if (ref.path) {
      const asAbsolute = path.resolve(ref.path);
      candidates.add(asAbsolute);
    }

    if (!ref.filename) {
      continue;
    }

    const filename = ref.filename;
    const subfolder = ref.subfolder || '';
    const typedRoot =
      ref.type === 'temp' ? comfyTemp : ref.type === 'input' ? comfyInput : comfyOutput;

    candidates.add(path.join(typedRoot, subfolder, filename));
    if (typedRoot !== comfyOutput) candidates.add(path.join(comfyOutput, subfolder, filename));
    if (typedRoot !== comfyTemp) candidates.add(path.join(comfyTemp, subfolder, filename));
  }

  for (const candidate of candidates) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      return candidate;
    }
  }

  throw new Error('ComfyUI output file was not found on disk.');
};

const postPrompt = async (
  port: number,
  prompt: Record<string, any>
): Promise<{ promptId: string }> => {
  const payload = {
    prompt,
    client_id: randomUUID(),
  };

  const response = await fetchJson(`http://127.0.0.1:${port}/prompt`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  });

  const promptId = typeof response.prompt_id === 'string' ? response.prompt_id : undefined;
  if (!promptId) {
    throw new Error(`ComfyUI prompt submission failed: ${JSON.stringify(response)}`);
  }

  return { promptId };
};

const waitForPromptOutput = async (
  port: number,
  promptId: string,
  outputNodeId: string,
  timeoutMs: number
): Promise<Record<string, any>> => {
  const started = Date.now();
  let lastStatus = 'queued';

  while (Date.now() - started < timeoutMs) {
    const history = await fetchJson(
      `http://127.0.0.1:${port}/history/${promptId}`,
      undefined,
      15000
    );
    const entry = history[promptId] as Record<string, any> | undefined;

    if (entry) {
      const status = entry.status as Record<string, any> | undefined;
      const statusText = typeof status?.status_str === 'string' ? status.status_str : undefined;
      if (statusText) {
        lastStatus = statusText;
      }

      if (statusText === 'error') {
        const messages = Array.isArray(status?.messages) ? status.messages : [];
        throw new Error(`ComfyUI prompt failed: ${JSON.stringify(messages)}`);
      }

      const outputs = entry.outputs as Record<string, any> | undefined;
      const outputNode = outputs?.[outputNodeId];
      if (outputNode) {
        return outputNode;
      }
    }

    await new Promise(resolve => setTimeout(resolve, 1000));
  }

  throw new Error(`ComfyUI prompt timed out after ${timeoutMs}ms (last status: ${lastStatus}).`);
};

export const stageComfyImageInput = ({
  comfyRoot,
  imagePath,
  prefix = 'p1_image_input',
}: StageComfyImageInputParams): string => {
  const absoluteInput = path.resolve(imagePath);
  if (!fs.existsSync(absoluteInput)) {
    throw new Error(`Input image does not exist: ${absoluteInput}`);
  }

  const ext = path.extname(absoluteInput) || '.png';
  const safePrefix = sanitizeFileComponent(prefix);
  const fileName = `${safePrefix}_${Date.now()}_${randomUUID().slice(0, 8)}${ext}`;
  const destination = path.join(inputDir(comfyRoot), fileName);

  fs.copyFileSync(absoluteInput, destination);
  return fileName;
};

export const executeComfyPrompt = async (
  params: ExecuteComfyPromptParams
): Promise<ComfyRunPromptResult> => {
  return await withPromptLock(params.port, async () => {
    const started = Date.now();
    const timeoutMs = Number.isFinite(params.timeoutMs)
      ? Number(params.timeoutMs)
      : DEFAULT_TIMEOUT_MS;

    const submitted = await postPrompt(params.port, params.prompt);
    const outputNode = await waitForPromptOutput(
      params.port,
      submitted.promptId,
      params.outputNodeId,
      timeoutMs
    );
    const sourcePath = resolveGeneratedAssetPath(params.comfyRoot, outputNode);

    const destinationPath = resolveDestinationPath(
      params.outputPath,
      sourcePath,
      params.defaultOutputBaseName || `comfy_${Date.now()}`
    );
    fs.copyFileSync(sourcePath, destinationPath);

    return {
      promptId: submitted.promptId,
      outputPath: destinationPath,
      elapsedSec: Number(((Date.now() - started) / 1000).toFixed(2)),
    };
  });
};

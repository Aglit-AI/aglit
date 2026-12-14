import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as crypto from 'crypto';
import { CARTESIA_VOICE_AGENT_VOICE_IDS } from '@aglit-ai/types';
import Cartesia, { toFile } from '@cartesia/cartesia-js';
import { container } from 'tsyringe';
import { FileStorageManager } from '../core/file-storage-manager';
import { RemoteAccessService } from '../remote/remote-access-service';
import { normalizeSpeechTextForTts } from './speech-text-normalizer';

export const CARTESIA_API_VERSION = '2026-03-01';
export const CARTESIA_STT_MODEL = 'ink-whisper';
export const CARTESIA_TTS_MODEL = 'sonic-3.5';
export const CARTESIA_DEFAULT_VOICE_ID = CARTESIA_VOICE_AGENT_VOICE_IDS.masculine;
export const CARTESIA_DEFAULT_SAMPLE_RATE = 44100;

const UUID_VOICE_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

interface CartesiaWord {
  word?: string;
  start?: number;
  end?: number;
}

interface CartesiaSTTResponse {
  text?: string;
  language?: string;
  duration?: number;
  words?: CartesiaWord[];
}

interface CartesiaSTTResult {
  text: string;
  language?: string;
  durationSeconds?: number;
  words?: CartesiaWord[];
}

export interface CartesiaTTSOptions {
  modelId?: string;
  voiceId?: string;
  speed?: number;
  language?: string;
  outputPath?: string;
  sampleRate?: number;
}

export interface CartesiaTTSResult {
  path: string;
  audio: Buffer;
  durationMs?: number;
  characterCount: number;
}

export interface TTSAnimation {
  name: string;
  time: number;
  loop?: boolean;
  duration?: number;
}

export interface TTSEmotion {
  name: string;
  position: number;
  intensity?: number;
}

export interface TTSPhoneme {
  phoneme: string;
  start: number;
  end: number;
}

export interface SpeakOptions {
  text: string;
  voice?: string;
  speed?: number;
  lang?: string;
  outputPath?: string;
}

export interface SpeakResult {
  path?: string;
  durationMs?: number;
  error?: string;
  animations?: TTSAnimation[];
  emotions?: TTSEmotion[];
  phonemes?: TTSPhoneme[];
}

const DEFAULT_THIRD_PARTY_API_BASE_URL = 'https://3p-api.aglit.ai';
const SIGNATURE_VERSION = 'v1';
const SIGNATURE_ALGORITHM = 'RSA-SHA256';

let cachedStorageManager: FileStorageManager | null = null;
let cachedPrivateKey: string | null = null;
let cachedPrivateKeyFingerprint: string | null = null;

function resolveThirdPartyAPIBaseUrl(): string {
  return (
    process.env.AGLIT_3P_API_BASE_URL ||
    process.env.AGLIT_THIRD_PARTY_API_BASE_URL ||
    DEFAULT_THIRD_PARTY_API_BASE_URL
  )
    .trim()
    .replace(/\/+$/, '');
}

function getStorageManager(): FileStorageManager {
  if (cachedStorageManager) {
    return cachedStorageManager;
  }
  if (container.isRegistered('FileStorageManager')) {
    cachedStorageManager = container.resolve<FileStorageManager>('FileStorageManager');
  } else if (container.isRegistered('StorageManager')) {
    cachedStorageManager = container.resolve<FileStorageManager>('StorageManager');
  } else {
    cachedStorageManager = new FileStorageManager();
  }
  return cachedStorageManager;
}

function getAppPrivateKey(): string {
  if (cachedPrivateKey) {
    return cachedPrivateKey;
  }
  const keyPath = getStorageManager().getFullFilePath(['app-rsa-key.pem'], { ensureParent: true });
  if (!fs.existsSync(keyPath)) {
    throw new Error(
      'Missing app-rsa-key.pem for signed 3P API requests. Remote access identity must be seeded before using Cartesia voice mode.'
    );
  }
  cachedPrivateKey = fs.readFileSync(keyPath, 'utf8');
  return cachedPrivateKey;
}

function getAppPrivateKeyFingerprint(): string {
  if (cachedPrivateKeyFingerprint) {
    return cachedPrivateKeyFingerprint;
  }
  const publicKeyDer = crypto
    .createPublicKey(getAppPrivateKey())
    .export({ format: 'der', type: 'spki' });
  cachedPrivateKeyFingerprint = crypto.createHash('sha256').update(publicKeyDer).digest('hex');
  return cachedPrivateKeyFingerprint;
}

export async function getCartesiaSignedDeviceDiagnostics(): Promise<{
  deviceId: string;
  keyFingerprint: string;
  baseUrl: string;
}> {
  return {
    deviceId: await container.resolve(RemoteAccessService).getRegisteredDeviceId(),
    keyFingerprint: getAppPrivateKeyFingerprint(),
    baseUrl: resolveThirdPartyAPIBaseUrl(),
  };
}

function sha256Hex(buffer: Buffer): string {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function base64Url(buffer: Buffer): string {
  return buffer.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function buildCanonicalDeviceRequest(params: {
  method: string;
  path: string;
  timestamp: string;
  nonce: string;
  deviceId: string;
  bodySha256: string;
}): string {
  return [
    `method=${params.method.toUpperCase()}`,
    `path=${params.path}`,
    `timestamp=${params.timestamp}`,
    `nonce=${params.nonce}`,
    `deviceId=${params.deviceId}`,
    `bodySha256=${params.bodySha256}`,
  ].join('\n');
}

async function signedDeviceFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const request = new Request(input, init);
  const method = request.method || init?.method || 'GET';
  const url = new URL(request.url);
  const signedPath = `${url.pathname}${url.search}`;
  const body =
    method === 'GET' || method === 'HEAD'
      ? Buffer.alloc(0)
      : Buffer.from(await request.clone().arrayBuffer());
  const bodySha256 = sha256Hex(body);
  const timestamp = new Date().toISOString();
  const nonce = crypto.randomUUID();
  const deviceId = await container.resolve(RemoteAccessService).getRegisteredDeviceId();
  const canonical = buildCanonicalDeviceRequest({
    method,
    path: signedPath,
    timestamp,
    nonce,
    deviceId,
    bodySha256,
  });
  const signature = crypto.sign('RSA-SHA256', Buffer.from(canonical, 'utf8'), {
    key: getAppPrivateKey(),
    padding: crypto.constants.RSA_PKCS1_PADDING,
  });

  const headers = new Headers(request.headers);
  headers.set('x-aglit-device-id', deviceId);
  headers.set('x-aglit-request-timestamp', timestamp);
  headers.set('x-aglit-request-nonce', nonce);
  headers.set('x-aglit-signed-path', signedPath);
  headers.set('x-aglit-body-sha256', bodySha256);
  headers.set('x-aglit-signature-version', SIGNATURE_VERSION);
  headers.set('x-aglit-signature-algorithm', SIGNATURE_ALGORITHM);
  headers.set('x-aglit-request-signature', base64Url(signature));

  const response = await fetch(request.url, {
    ...init,
    method,
    headers,
    body: body.length > 0 ? body : undefined,
  } as RequestInit);
  if (!response.ok && !request.headers.get('cache-control')?.includes('no-store')) {
    const errorText = await response
      .clone()
      .text()
      .catch(() => '');
    console.warn('[CartesiaSpeech] Signed 3P API request failed', {
      status: response.status,
      deviceId,
      signedPath,
      keyFingerprint: getAppPrivateKeyFingerprint(),
      error: errorText.slice(0, 500),
    });
  }
  return response;
}

function createCartesiaClient(): Cartesia {
  const baseURL = `${resolveThirdPartyAPIBaseUrl()}/cartesia`;
  if (!baseURL.startsWith('https://') && process.env.AGLIT_3P_API_ALLOW_INSECURE_HTTP !== '1') {
    throw new Error('AGLIT_3P_API_BASE_URL must use HTTPS for signed Cartesia requests');
  }
  return new Cartesia({
    baseURL,
    apiKey: 'signed-device-request',
    fetch: signedDeviceFetch,
    defaultHeaders: {
      'Cartesia-Version': CARTESIA_API_VERSION,
    },
    timeout: Number(process.env.AGLIT_CARTESIA_TIMEOUT_MS) || 30000,
    maxRetries: Number(process.env.AGLIT_CARTESIA_MAX_RETRIES) || 1,
  });
}

function createWavBuffer(pcmData: Buffer, sampleRate: number): Buffer {
  const numChannels = 1;
  const bitsPerSample = 16;
  const byteRate = (sampleRate * numChannels * bitsPerSample) / 8;
  const blockAlign = (numChannels * bitsPerSample) / 8;

  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + pcmData.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(numChannels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write('data', 36);
  header.writeUInt32LE(pcmData.length, 40);

  return Buffer.concat([header, pcmData]);
}

function normalizeLanguage(language?: string): string | undefined {
  if (!language) return undefined;
  const normalized = language.toLowerCase().split(/[-_]/)[0];
  return normalized || undefined;
}

export function normalizeCartesiaVoiceId(voiceId?: string): string {
  const normalized = voiceId?.trim();
  if (normalized && UUID_VOICE_ID_PATTERN.test(normalized)) {
    return normalized;
  }
  return CARTESIA_DEFAULT_VOICE_ID;
}

export function resolveVoiceAndLanguage(
  voice?: string,
  language?: string,
  _text?: string
): { voice: string; lang: string; detectedLang?: string; blended?: boolean } {
  return {
    voice: normalizeCartesiaVoiceId(voice),
    lang: normalizeLanguage(language) || 'en',
    blended: false,
  };
}

export function parseActionMarkers(text: string, estimatedDuration = 3.0): TTSAnimation[] {
  if (!text || !text.includes('${action:')) {
    return [];
  }

  const animations: TTSAnimation[] = [];
  const pattern = /\$\{action:(\w+)(?::([^}|]+))?(?:\s*\|\|\s*['"][^'"]+['"])?\}/gi;
  const textWithoutMarkers = text.replace(pattern, '');
  const totalLength = textWithoutMarkers.length || 1;
  let cleanTextSoFar = 0;
  let lastEnd = 0;
  let match: RegExpExecArray | null;

  pattern.lastIndex = 0;
  while ((match = pattern.exec(text)) !== null) {
    cleanTextSoFar += text
      .slice(lastEnd, match.index)
      .replace(/\$\{action:\w+(?::[^}|]+)?(?:\s*\|\|\s*['"][^'"]+['"])?\}/g, '').length;

    const name = match[1].toLowerCase();
    const option = match[2];
    const time = (cleanTextSoFar / totalLength) * estimatedDuration;
    const animation: TTSAnimation = {
      name,
      time: Math.round(time * 1000) / 1000,
      duration: estimatedDuration - time,
    };

    if (option) {
      if (option.toLowerCase() === 'loop') {
        animation.loop = true;
      } else {
        const duration = Number.parseFloat(option);
        if (Number.isFinite(duration)) {
          animation.duration = duration;
        }
      }
    }

    animations.push(animation);
    lastEnd = match.index + match[0].length;
  }

  return animations;
}

function estimateWavDurationMs(buffer: Buffer): number | undefined {
  if (buffer.length < 44 || buffer.slice(0, 4).toString() !== 'RIFF') {
    return undefined;
  }
  const byteRate = buffer.readUInt32LE(28);
  if (!byteRate) return undefined;
  return Math.round(((buffer.length - 44) / byteRate) * 1000);
}

export async function transcribeWithCartesia(
  audioBuffer: Buffer,
  options: {
    modelId?: string;
    language?: string;
    sampleRate?: number;
  } = {}
): Promise<CartesiaSTTResult> {
  const sampleRate = options.sampleRate || 16000;
  const wavBuffer = createWavBuffer(audioBuffer, sampleRate);
  const language = normalizeLanguage(options.language);
  const client = createCartesiaClient();
  const data = (await client.stt.transcribe({
    file: await toFile(wavBuffer, 'speech.wav', { type: 'audio/wav' }),
    model: options.modelId || CARTESIA_STT_MODEL,
    language: language as any,
    timestamp_granularities: ['word'],
  })) as CartesiaSTTResponse;
  return {
    text: data.text?.trim() || '',
    language: data.language,
    durationSeconds: data.duration,
    words: data.words,
  };
}

export async function transcribeFileWithCartesia(
  filePath: string,
  options: {
    modelId?: string;
    language?: string;
  } = {}
): Promise<CartesiaSTTResult> {
  const language = normalizeLanguage(options.language);
  const client = createCartesiaClient();
  const data = (await client.stt.transcribe({
    file: await toFile(fs.createReadStream(filePath), path.basename(filePath)),
    model: options.modelId || CARTESIA_STT_MODEL,
    language: language as any,
    timestamp_granularities: ['word'],
  })) as CartesiaSTTResponse;

  return {
    text: data.text?.trim() || '',
    language: data.language,
    durationSeconds: data.duration,
    words: data.words,
  };
}

// The proxy owns the Cartesia credential. Keep the device request signed,
// use one attempt only and never silently substitute the device's default voice.
export const CARTESIA_NARRATION_MODEL = 'sonic-3.6';
export const CARTESIA_SKYLAR_ID = 'db6b0ed5-d5d3-463d-ae85-518a07d3c2b4';

export async function requestCartesiaNarration(text: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const base = resolveThirdPartyAPIBaseUrl();
  if (!base.startsWith('https://')) throw new Error('Narration requires HTTPS');
  return signedDeviceFetch(base + '/cartesia/tts/bytes', {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(60000)]),
    headers: {
      'content-type': 'application/json',
      'cartesia-version': CARTESIA_API_VERSION,
      'cache-control': 'no-store',
    },
    body: JSON.stringify({
      model_id: CARTESIA_NARRATION_MODEL,
      transcript: text,
      voice: { mode: 'id', id: CARTESIA_SKYLAR_ID },
      language: 'en',
      output_format: { container: 'wav', encoding: 'pcm_s16le', sample_rate: 44100 },
      generation_config: { speed: 1, volume: 1 },
    }),
  });
}

export async function synthesizeCartesiaToFile(
  text: string,
  options: CartesiaTTSOptions = {}
): Promise<CartesiaTTSResult> {
  const normalizedText = normalizeSpeechTextForTts(text);
  if (!normalizedText) {
    throw new Error('No speakable text provided for Cartesia TTS');
  }

  const sampleRate = options.sampleRate || CARTESIA_DEFAULT_SAMPLE_RATE;
  const outputPath =
    options.outputPath || path.join(os.tmpdir(), `cartesia-tts-${crypto.randomUUID()}.wav`);
  const speed =
    typeof options.speed === 'number' && Number.isFinite(options.speed)
      ? Math.max(0.5, Math.min(2, options.speed))
      : 1;

  const client = createCartesiaClient();
  const response = await client.tts.generate({
    model_id: options.modelId || CARTESIA_TTS_MODEL,
    transcript: normalizedText,
    voice: {
      mode: 'id',
      id: normalizeCartesiaVoiceId(options.voiceId),
    },
    output_format: {
      container: 'wav',
      encoding: 'pcm_s16le',
      sample_rate: sampleRate,
    },
    language: normalizeLanguage(options.language),
    generation_config: {
      speed,
    },
  } as any);

  const audio = Buffer.from(await response.arrayBuffer());
  await fs.promises.mkdir(path.dirname(outputPath), { recursive: true });
  await fs.promises.writeFile(outputPath, audio);
  return {
    path: outputPath,
    audio,
    durationMs: estimateWavDurationMs(audio),
    characterCount: normalizedText.length,
  };
}

export async function speak(options: SpeakOptions): Promise<SpeakResult> {
  try {
    const result = await synthesizeCartesiaToFile(options.text, {
      outputPath: options.outputPath,
      voiceId: options.voice,
      speed: options.speed,
      language: options.lang,
    });
    return {
      path: result.path,
      durationMs: result.durationMs,
      animations: parseActionMarkers(options.text, (result.durationMs || 3000) / 1000),
    };
  } catch (error) {
    return {
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

export async function prewarmCartesiaSpeech(): Promise<void> {
  if (process.env.AGLIT_CARTESIA_PREWARM_DISABLED === '1') {
    return;
  }
  const tempPath = path.join(os.tmpdir(), `cartesia-warmup-${crypto.randomUUID()}.wav`);
  try {
    await synthesizeCartesiaToFile('Ready', { outputPath: tempPath });
  } catch (error) {
    console.warn('[CartesiaSpeech] Warmup failed:', error instanceof Error ? error.message : error);
  } finally {
    fs.promises.unlink(tempPath).catch(() => undefined);
  }
}

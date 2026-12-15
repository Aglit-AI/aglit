import * as fs from 'node:fs/promises';
import type { ProviderModelSettings } from '@aglit-ai/types';
import type { FileStorageManager } from '../core/file-storage-manager';
import { synthesizeBuiltInSpeech } from './system-audio';

export class NarrationError extends Error {}

const providers = ['selected', 'claude', 'gemini', 'grok', 'codex', 'local', 'cartesia', 'openai_api'];

type TakeOptions = {
  storage: FileStorageManager;
  employeeId: string;
  outputPath: string;
  signal: AbortSignal;
  voiceSettings(): Promise<ProviderModelSettings>;
  readOpenAIKey(): Promise<string>;
};

const noCodexExport = 'Codex Voice has no standalone narration transport. No substitute voice was used.';

// The OS writer can include extra chunks before data, so do not assume a 44-byte header.
async function localTake(text: string, outputPath: string, signal: AbortSignal) {
  await synthesizeBuiltInSpeech(text, outputPath, signal);
  signal.throwIfAborted();
  await fs.chmod(outputPath, 0o600);
  const wav = await fs.readFile(outputPath, { signal });
  return { provider: 'local', voice: 'system-default', durationMs: wavDuration(wav) };
}

const STREAMING_SIZE = 0xffffffff;

// Cartesia streams WAV before it knows the length, so the RIFF and data sizes arrive as
// 0xFFFFFFFF placeholders. Once the whole body is read, write the real sizes so the saved
// take is a normal WAV and the strict checks below still apply. Other input is unchanged.
function finalizeStreamingWav(wav: Buffer): Buffer {
  if (wav.length < 44 || wav.toString('ascii', 0, 4) !== 'RIFF' || wav.toString('ascii', 8, 12) !== 'WAVE' ||
      wav.readUInt32LE(4) !== STREAMING_SIZE) return wav;
  const fixed = Buffer.from(wav);
  for (let i = 12; i + 8 <= fixed.length;) {
    const name = fixed.toString('ascii', i, i + 4);
    const length = fixed.readUInt32LE(i + 4);
    if (name === 'data') {
      if (length === STREAMING_SIZE || i + 8 + length > fixed.length) {
        const actual = fixed.length - i - 8;
        fixed.writeUInt32LE(actual - (actual % 2), i + 4);
      }
      fixed.writeUInt32LE(fixed.length - 8, 4);
      return fixed;
    }
    if (length === STREAMING_SIZE) break;
    i += 8 + length + (length % 2);
  }
  throw new NarrationError('Narration returned a streamed WAV without audio data.');
}

function wavDuration(wav: Buffer, expectedRate?: number) {
  if (wav.length < 44 || wav.toString('ascii', 0, 4) !== 'RIFF' ||
      wav.toString('ascii', 8, 12) !== 'WAVE' ||
      (expectedRate && wav.readUInt32LE(4) + 8 !== wav.length))
    throw new NarrationError('Narration returned an invalid WAV.');
  let byteRate = 0;
  for (let i = 12; i + 8 <= wav.length;) {
    const name = wav.toString('ascii', i, i + 4);
    const length = wav.readUInt32LE(i + 4);
    if (i + 8 + length > wav.length) break;
    if (name === 'fmt ' && length >= 16) {
      byteRate = wav.readUInt32LE(i + 16);
      if (expectedRate && (wav.readUInt16LE(i + 8) !== 1 || wav.readUInt16LE(i + 10) !== 1 ||
          wav.readUInt32LE(i + 12) !== expectedRate || byteRate !== expectedRate * 2 ||
          wav.readUInt16LE(i + 20) !== 2 || wav.readUInt16LE(i + 22) !== 16))
        throw new NarrationError('Unexpected Cartesia PCM format.');
    }
    if (name === 'data' && length && byteRate) {
      if (expectedRate && (length % 2 || length < byteRate / 10 ||
          !wav.subarray(i + 8, i + 8 + length).some(byte => byte !== 0)))
        throw new NarrationError('Cartesia returned empty or incomplete audio.');
      return Math.round(1000 * length / byteRate);
    }
    i += 8 + length + (length % 2);
  }
  throw new NarrationError('Narration returned an incomplete WAV.');
}

export async function narrate(args: Record<string, unknown>, options: TakeOptions) {
  const { signal, outputPath } = options;
  const provider = args.provider === undefined ? 'selected' : args.provider;
  signal.throwIfAborted();
  if (typeof provider !== 'string' || !providers.includes(provider) ||
      typeof args.text !== 'string' || !args.text.trim() || args.text.length > 2000)
    throw new NarrationError('Choose a supported narration provider and supply 1–2000 script characters.');
  const text = args.text.trim();
  if (provider === 'codex') throw new NarrationError(noCodexExport);
  if (provider === 'openai_api') {
    const { narrationModel, renderNarration, narrationEndpoint } = await import('./openai-narration');
    narrationEndpoint(options.employeeId);
    const voice = args.voice ?? 'marin';
    if ((voice !== 'marin' && voice !== 'cedar') || (args.direction !== undefined &&
        (typeof args.direction !== 'string' || args.direction.length > 500)))
      throw new NarrationError('Use marin or cedar and up to 500 direction characters.');
    const authorization = await options.readOpenAIKey();
    const { wav, ...details } = await renderNarration({ text, voice, direction: args.direction }, authorization, signal);
    if (authorization !== await options.readOpenAIKey()) throw new NarrationError('Narration connection changed.');
    await fs.writeFile(outputPath, wav, { flag: 'wx', mode: 0o600, signal });
    return { ...details, provider, model: narrationModel, voice };
  }
  if (args.direction !== undefined)
    throw new NarrationError('Separate performance direction requires openai_api. For native narration, use punctuation in the script.');
  if (provider === 'cartesia') {
    const { requestCartesiaNarration, CARTESIA_NARRATION_MODEL, CARTESIA_SKYLAR_ID } =
      await import('./cartesia-speech-service');
    if (args.voice !== undefined && args.voice !== 'skylar' && args.voice !== CARTESIA_SKYLAR_ID)
      throw new NarrationError('Cartesia narration supports the stock Skylar voice only.');
    const response = await requestCartesiaNarration(text, signal);
    const cache = response.headers.get('x-aglit-cache');
    if (!response.ok || (cache !== 'miss' && cache !== 'bypass')) {
      await response.body?.cancel();
      throw new NarrationError(response.ok
        ? 'Cartesia returned cached or unverifiable audio. No take saved.'
        : 'Signed Cartesia request failed (HTTP ' + response.status + '). No fallback was used.');
    }
    const wav = finalizeStreamingWav(Buffer.from(await response.arrayBuffer()));
    signal.throwIfAborted();
    const durationMs = wavDuration(wav, 44100);
    const responseId = response.headers.get('cartesia-request-id') ?? response.headers.get('request-id');
    await fs.writeFile(outputPath, wav, { flag: 'wx', mode: 0o600, signal });
    return { provider, model: CARTESIA_NARRATION_MODEL, voice: CARTESIA_SKYLAR_ID,
      durationMs, cache, responseId: responseId ?? undefined };
  }
  if (provider === 'local') {
    if (args.voice !== undefined) throw new NarrationError('Local narration uses the system default voice.');
    return localTake(text, outputPath, signal);
  }
  const { resolveDeviceVoice } = await import('./device-speech-service');
  const settings = await options.voiceSettings();
  signal.throwIfAborted();
  const route = await resolveDeviceVoice(options.storage, settings, provider).catch(() => {
    throw new NarrationError('No unambiguous matching voice connection. Check the selected Voice account and sign-in.');
  });
  if (route.provider === 'codex') throw new NarrationError(noCodexExport);
  const voice = args.voice ?? route.voice;
  if (typeof voice !== 'string' || !voice.trim() || voice.length > 128)
    throw new NarrationError('Invalid narration voice.');
  if (voice !== route.voice) {
    const { realtimeVoiceCatalogForProvider } = await import('@aglit-ai/types');
    if (route.account.voice || route.provider === 'claude' ||
        !realtimeVoiceCatalogForProvider(route.provider).supported.includes(voice))
      throw new NarrationError('That voice is unavailable on this account. Omit voice to use its configured voice.');
  }
  const { synthesizeNativeVoiceSpeech, speechWav } = await import('@aglit-ai/runtime-api/node/providers/voice-bridge/speech');
  const audio = await synthesizeNativeVoiceSpeech(route.account, text, voice, signal);
  await route.account.assertCurrent();
  signal.throwIfAborted();
  await fs.writeFile(outputPath, speechWav(audio), { flag: 'wx', mode: 0o600, signal });
  return { provider: route.provider, voice, durationMs: Math.round(audio.pcm.length * 500 / audio.sampleRate) };
}

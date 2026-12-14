import { playDeviceSpeech, synthesizeBuiltInSpeech } from './system-audio';
export { playDeviceSpeech, synthesizeBuiltInSpeech } from './system-audio';
import * as fs from 'node:fs/promises';
import { selectProviderRealtimeVoice, type ProviderModelSettings } from '@aglit-ai/types';
import { speechWav, synthesizeNativeVoiceSpeech, type SpeechAudio } from '@aglit-ai/runtime-api/node/providers/voice-bridge/speech';
import { userModelConnections, currentModelOwner } from '../provider/user-model-connections';
import { selectedConsumerVoiceConnection } from '../provider/consumer-voice-connections';
import { resolveUserModelConnection } from '../provider/model-connection-broker';
import { synthesizeOwnedCodexSpeech } from '../provider/codex-native-invocation';
import type { FileStorageManager } from '../core/file-storage-manager';

export type DeviceSpeechResult = {
  provider: string; voice: string; fallback: boolean; fallback_reason?: 'provider_unavailable';
};
const activeDevices = new Set<string>();

export async function resolveDeviceVoice(
  storage: FileStorageManager, settings: ProviderModelSettings, requested = 'selected'
) {
  const owner = await currentModelOwner(storage);
  const service = await userModelConnections(storage, owner.email);
  const selected = await selectedConsumerVoiceConnection(storage, owner);
  let connection: string;
  if (requested === 'selected') {
    connection = selected ?? (await resolveUserModelConnection(storage,
      settings.chatProvider ?? 'codex', settings.useModelProxy === true, settings.chatEndpointId, settings.chatModel ?? undefined)).id;
  } else {
    const { consumerVoiceForProvider } = await import('../provider/consumer-voice-connections');
    const consumer = await consumerVoiceForProvider(storage, owner, requested, selected);
    if (consumer) connection = consumer;
    else {
      const { nativeVoiceAccountAvailable } = await import('@aglit-ai/runtime-api/node/providers/model-connection-service');
      const candidates = (await service.detectedAccounts()).filter(candidate =>
        nativeVoiceAccountAvailable(candidate) && candidate.models.some(model => model.provider === requested));
      const exact = candidates.find(candidate => candidate.id === settings.chatEndpointId);
      if (!exact && candidates.length !== 1) throw Error('Select a single available voice connection');
      connection = (exact ?? candidates[0]).id;
    }
  }
  const account = await service.acquireNativeVoiceAccount(connection);
  const provider = account.provider ?? 'codex';
  if (requested !== 'selected' && provider !== requested) throw Error('Voice provider mismatch');
  const voice = account.voice ?? selectProviderRealtimeVoice({ ...settings, chatProvider: provider }).voice;
  return { account, provider, voice };
}

/** Exact Voice account and gender mapping; OS TTS is the only fallback. */
export async function speakOnDevice(options: {
  storage: FileStorageManager; employeeId: string; sessionId: string; text: string;
  settings: ProviderModelSettings; outputPath: string; signal: AbortSignal;
}): Promise<DeviceSpeechResult> {
  const { storage, employeeId, sessionId, text, settings, outputPath, signal } = options;
  if (!text.trim() || text.length > 8000) throw Error('Speech text must contain 1–8000 characters');
  signal.throwIfAborted();
  const key = storage.userDataPath;
  if (activeDevices.has(key)) throw Error('This device is already speaking');
  activeDevices.add(key);
  let result: DeviceSpeechResult;
  let stage: 'account' | 'synthesis' = 'account';
  let audio: SpeechAudio | undefined;
  try {
    try {
      const { account, provider, voice } = await resolveDeviceVoice(storage, settings);
      stage = 'synthesis';
      audio = provider === 'codex'
        ? await synthesizeOwnedCodexSpeech({ sessionId, employeeId, text, voice, signal })
        : await synthesizeNativeVoiceSpeech(account, text, voice, signal);
      await account.assertCurrent(); signal.throwIfAborted();
      result = { provider, voice, fallback: false };
    } catch (error) {
      // Cancellation is not provider failure and must never start another voice.
      signal.throwIfAborted();
      audio = undefined;
      const reason = error instanceof Error && ['Native speech owner unavailable', 'Native speech owner unavailable or busy',
        'Selected account has no native speech transport', 'Native account speech unavailable'].includes(error.message)
        ? error.message : 'Selected Voice transport unavailable';
      console.warn('[DeviceSpeech] Built-in fallback', { stage, reason });
      await fs.rm(outputPath, { force: true });
      await synthesizeBuiltInSpeech(text, outputPath, signal);
      result = { provider: 'local', voice: 'system-default', fallback: true, fallback_reason: 'provider_unavailable' };
    }
    signal.throwIfAborted();
    // Storage/playback errors must not repeat speech through another synthesizer.
    if (audio) await fs.writeFile(outputPath, speechWav(audio), { mode: 0o600 });
    await playDeviceSpeech(outputPath, signal);
    return result;
  } finally { activeDevices.delete(key); }
}

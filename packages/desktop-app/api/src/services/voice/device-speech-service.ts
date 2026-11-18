import { spawn } from 'node:child_process';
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

/** No shell interpolation or text in command-line/process listings. */
async function audioCommand(command: string, args: string[], signal: AbortSignal, input = '') {
  signal.throwIfAborted();
  await new Promise<void>((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true, signal });
    const deadline = setTimeout(() => { child.kill(); reject(Error('Device speech command timed out')); }, 120_000);
    child.once('error', () => { clearTimeout(deadline); reject(Error('Device speech command unavailable')); });
    child.once('close', code => {
      clearTimeout(deadline);
      code === 0 ? resolve() : reject(Error('Device speech command failed'));
    });
    child.stdin.on('error', () => {}); child.stdin.end(input);
  });
}
const powershell = 'powershell.exe';
export async function synthesizeBuiltInSpeech(text: string, outputPath: string, signal: AbortSignal) {
  if (process.platform === 'darwin') {
    await audioCommand('/usr/bin/say', ['-o', outputPath, '--file-format=WAVE', '--data-format=LEI16@22050', '-f', '-'], signal, text);
  } else if (process.platform === 'win32') {
    // Both values travel over stdin; neither can become PowerShell source.
    await audioCommand(powershell, ['-NoProfile', '-NonInteractive', '-Command',
      "Add-Type -AssemblyName System.Speech; $v = [Console]::In.ReadToEnd() | ConvertFrom-Json; $s = New-Object System.Speech.Synthesis.SpeechSynthesizer; try { $s.SetOutputToWaveFile($v.path); $s.Speak([string]$v.text) } finally { $s.Dispose() }"],
      signal, JSON.stringify({ path: outputPath, text }));
  } else {
    await audioCommand('espeak', ['--stdin', '-w', outputPath], signal, text);
  }
}
export async function playDeviceSpeech(outputPath: string, signal: AbortSignal) {
  if (process.platform === 'darwin') await audioCommand('/usr/bin/afplay', [outputPath], signal);
  else if (process.platform === 'win32') await audioCommand(powershell,
    ['-NoProfile', '-NonInteractive', '-Command',
      "$p = New-Object System.Media.SoundPlayer([Console]::In.ReadToEnd()); try { $p.PlaySync() } finally { $p.Dispose() }"],
    signal, outputPath);
  else await audioCommand('aplay', [outputPath], signal);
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
      const owner = await currentModelOwner(storage);
      const service = await userModelConnections(storage);
      const selectedVoice = await selectedConsumerVoiceConnection(storage, owner);
      const connection = selectedVoice ?? (await resolveUserModelConnection(storage,
        settings.chatProvider ?? 'codex', settings.useModelProxy === true, settings.chatEndpointId, settings.chatModel ?? undefined)).id;
      const account = await service.acquireNativeVoiceAccount(connection);
      const provider = account.provider ?? 'codex';
      const voice = account.voice ?? selectProviderRealtimeVoice({ ...settings, chatProvider: provider }).voice;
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

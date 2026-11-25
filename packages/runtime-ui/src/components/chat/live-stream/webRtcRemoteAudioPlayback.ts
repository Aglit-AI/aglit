// Only named, installed cable endpoints may receive a forwarded microphone.
// The system default can be a physical speaker and must never be a fallback.
const AGLIT_MICROPHONE_OUTPUT = /^Aglit Microphone(?: \([^)]*\))?$/i;
const MICROPHONE_CABLE_OUTPUT = /blackhole|soundflower|\bcable(?:-[a-z])? input\b|\bvirtual cable\b/i;

export type MicrophoneCableSetupResult = { success: boolean; restartRequired?: boolean; error?: string };
const MISSING_CABLE = 'MicrophoneCableMissing';

export const findRemoteMicrophoneOutput = async (): Promise<MediaDeviceInfo> => {
  const devices = await navigator.mediaDevices.enumerateDevices();
  const explicitOutputs = devices.filter(device => device.kind === 'audiooutput' &&
    device.deviceId !== 'default' && device.deviceId !== 'communications');
  // Prefer our bundled cable even when a legacy cable remains installed.
  // Keep ambiguous Aglit endpoints fail-closed instead of falling through.
  const aglitOutputs = explicitOutputs.filter(device => AGLIT_MICROPHONE_OUTPUT.test(device.label));
  const outputs = aglitOutputs.length > 0 ? aglitOutputs :
    explicitOutputs.filter(device => MICROPHONE_CABLE_OUTPUT.test(device.label));
  if (outputs.length === 0) {
    const error = new Error('Microphone forwarding needs a virtual audio cable on the remote desktop. Set up Aglit Microphone or a compatible cable, then select its recording endpoint as the microphone in the remote app.');
    error.name = MISSING_CABLE;
    throw error;
  }
  if (outputs.length !== 1) {
    throw new Error('Multiple virtual audio cables are available on the remote desktop. Leave one microphone cable enabled, then retry sharing your microphone.');
  }
  return outputs[0];
};

// No cable yet: ask the desktop app to install one (an administrator approves
// the system prompt on the remote computer), then wait for the device to appear.
const findOrSetUpRemoteMicrophoneOutput = async (
  isUsable: () => boolean,
  setupCable?: () => Promise<MicrophoneCableSetupResult>,
): Promise<MediaDeviceInfo | null> => {
  try {
    return await findRemoteMicrophoneOutput();
  } catch (error) {
    if (!setupCable || !(error instanceof Error) || error.name !== MISSING_CABLE) throw error;
    const result = await setupCable();
    if (!isUsable()) return null;
    if (!result.success) throw result.error ? new Error(result.error) : error;
    for (let attempt = 0; attempt < 20; attempt++) {
      try {
        return await findRemoteMicrophoneOutput();
      } catch (retryError) {
        if (!(retryError instanceof Error) || retryError.name !== MISSING_CABLE) throw retryError;
      }
      await new Promise(resolve => window.setTimeout(resolve, 1000));
      if (!isUsable()) return null;
    }
    throw new Error(result.restartRequired
      ? 'The microphone device is installed. Restart the remote computer to finish, then share your microphone again.'
      : 'The microphone device was installed but has not appeared yet. Share your microphone again in a moment.');
  }
};

export const attachRemoteAudioTrack = async ({
  audio,
  isCurrent,
  onPlayError,
  onRouted,
  setupCable,
  track,
}: {
  audio: HTMLAudioElement;
  isCurrent: () => boolean;
  onPlayError?: (error: unknown) => void;
  onRouted?: (deviceLabel: string) => void;
  setupCable?: () => Promise<MicrophoneCableSetupResult>;
  track: MediaStreamTrack;
}): Promise<void> => {
  // Do not attach media until routing succeeds. Even autoplay must be unable
  // to send microphone audio to a physical/default output while awaiting IPC.
  audio.autoplay = false;
  audio.muted = true;
  try {
    if (typeof audio.setSinkId !== 'function') {
      throw new Error('This remote desktop cannot route your microphone to a virtual audio cable.');
    }
    const output = await findOrSetUpRemoteMicrophoneOutput(
      () => isCurrent() && track.readyState === 'live', setupCable);
    if (!output || !isCurrent() || track.readyState !== 'live') return;
    await audio.setSinkId(output.deviceId);
    if (!isCurrent() || track.readyState !== 'live') return;
    // Keep this receiver's exact track; event streams can contain unrelated media.
    audio.srcObject = new MediaStream([track]);
    audio.volume = 1;
    audio.muted = false;
    await audio.play();
    if (!isCurrent()) stopRemoteAudioPlayback(audio);
    else onRouted?.(output.label);
  } catch (error) {
    stopRemoteAudioPlayback(audio);
    if (isCurrent()) onPlayError?.(error);
  }
};

export const stopRemoteAudioPlayback = (audio: HTMLAudioElement | null): void => {
  if (!audio) {
    return;
  }
  audio.autoplay = false;
  audio.muted = true;
  try {
    audio.pause();
  } catch {
    // Ignore media-element cleanup races.
  }
  audio.srcObject = null;
};

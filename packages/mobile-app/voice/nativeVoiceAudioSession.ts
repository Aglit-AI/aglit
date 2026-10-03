type Scope = {
  agentId: string;
  sessionId: string;
  deviceId?: string | null;
  workspaceId?: string | null;
  title?: string | null;
};
type AudioMode = {
  allowsRecording: boolean;
  playsInSilentMode: boolean;
  shouldPlayInBackground: boolean;
  interruptionMode: 'mixWithOthers' | 'mixWithOthers';
};
type Dependencies = {
  setAudioMode(mode: AudioMode): Promise<unknown>;
  module?: {
    startVoiceSession(scope: Scope): Promise<{ active: boolean; sessionId?: string }>;
    stopVoiceSession(): Promise<unknown>;
  };
};

/** Native background Voice may start only after both audio and native session activation succeed. */
export async function activateNativeVoiceAudio(
  scope: Scope,
  dependencies: Dependencies
): Promise<void> {
  if (!dependencies.module?.startVoiceSession || !dependencies.module.stopVoiceSession) {
    throw new Error('This app build does not include native background Voice.');
  }
  try {
    await dependencies.setAudioMode({
      allowsRecording: true,
      playsInSilentMode: true,
      shouldPlayInBackground: true,
      interruptionMode: 'mixWithOthers',
    });
    const result = await dependencies.module.startVoiceSession(scope);
    if (!result.active || (result.sessionId && result.sessionId !== scope.sessionId)) {
      throw new Error('The native Voice session did not activate for this chat.');
    }
  } catch (error) {
    try {
      await dependencies.module.stopVoiceSession();
    } catch {
      /* Continue releasing audio. */
    }
    try {
      await dependencies.setAudioMode({
        allowsRecording: false,
        playsInSilentMode: true,
        shouldPlayInBackground: false,
        interruptionMode: 'mixWithOthers',
      });
    } catch {
      /* Preserve the original activation failure. */
    }
    throw error;
  }
}

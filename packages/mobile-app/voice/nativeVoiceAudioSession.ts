type Scope = {
  employeeId: string;
  sessionId: string;
  deviceId?: string | null;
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
  backgroundAudioAllowed?: boolean;
  module?: {
    startVoiceSession(scope: Scope): Promise<{ active: boolean; platform?: string; sessionId?: string }>;
    stopVoiceSession(): Promise<unknown>;
  };
};

/**
 * employeeId owns persona selection and authorization. Older installed audio-only
 * modules used agentId for this same value. Adapt only their exact pre-activation
 * rejection; never retry audio, transport or authorization failures.
 */
export async function startNativeVoiceAudioSession(
  scope: Scope,
  module: NonNullable<Dependencies['module']>
): Promise<{ active: boolean; platform?: string; sessionId?: string }> {
  if (!scope.employeeId?.trim() || !scope.sessionId?.trim()) {
    throw new Error('employeeId and sessionId are required');
  }
  const input: Scope = {
    employeeId: scope.employeeId,
    sessionId: scope.sessionId,
    deviceId: scope.deviceId,
    title: scope.title,
  };
  try {
    return await module.startVoiceSession(input);
  } catch (error) {
    const rejection = error as { code?: unknown; message?: unknown } | null;
    if (rejection?.code !== 'INVALID_ARGUMENTS' ||
        rejection.message !== 'agentId and sessionId are required') throw error;
    // Both old native implementations reject before activating audio. This alias
    // stays inside the local audio module and never selects another employee.
    const legacyInput = { ...input, agentId: input.employeeId };
    return module.startVoiceSession(legacyInput);
  }
}

/** Voice may start only after audio and the app's native session activation succeed. */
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
      shouldPlayInBackground: dependencies.backgroundAudioAllowed !== false,
      interruptionMode: 'mixWithOthers',
    });
    const result = await startNativeVoiceAudioSession(scope, dependencies.module);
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

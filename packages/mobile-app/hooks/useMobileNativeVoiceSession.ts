import { useCallback } from 'react';
import { Platform } from 'react-native';
import { setAudioModeAsync } from 'expo-audio';

import { MobileVoiceSessionModule } from '../config/mobileAppConstants';
import { activateNativeVoiceAudio, startNativeVoiceAudioSession } from '../voice/nativeVoiceAudioSession';

type NativeVoiceSessionInput = {
  employeeId: string;
  sessionId: string;
  title?: string | null;
  deviceId?: string | null;
  source: string;
  requireActive?: boolean;
};

type MobileNativeVoiceSessionOptions = {
  logAppEvent?: (eventName: string, params?: any) => void;
};

export function isMobileVoiceMode(mode: unknown): boolean {
  return mode === 'voice' || mode === 'speak';
}

export function useMobileNativeVoiceSession(options: MobileNativeVoiceSessionOptions = {}) {
  const { logAppEvent } = options;

  const startNativeVoiceSession = useCallback(
    async (input: NativeVoiceSessionInput): Promise<void> => {
      if (input.requireActive) {
        await activateNativeVoiceAudio(input, {
          setAudioMode: setAudioModeAsync,
          backgroundAudioAllowed: Platform.OS !== 'android',
          module: MobileVoiceSessionModule,
        });
        return;
      }
      try {
        await setAudioModeAsync({
          allowsRecording: true,
          playsInSilentMode: true,
          shouldPlayInBackground: Platform.OS !== 'android',
          interruptionMode: 'mixWithOthers',
        });
      } catch (error) {
        console.warn('[mobile voice] Failed to configure native audio mode', error);
        logAppEvent?.('mobile_voice_audio_mode_failed', {
          source: input.source,
          platform: Platform.OS,
          error: error instanceof Error ? error.message : String(error),
        });
      }

      if (!MobileVoiceSessionModule?.startVoiceSession) {
        logAppEvent?.('mobile_voice_native_module_unavailable', {
          source: input.source,
          platform: Platform.OS,
        });
        return;
      }

      try {
        const result = await startNativeVoiceAudioSession({
          employeeId: input.employeeId,
          sessionId: input.sessionId,
          title: input.title ?? null,
          deviceId: input.deviceId ?? null,
        }, MobileVoiceSessionModule);
        logAppEvent?.('mobile_voice_native_session_started', {
          source: input.source,
          platform: result.platform ?? Platform.OS,
          session_id: input.sessionId,
          employee_id: input.employeeId,
          native_active: result.active === true,
        });
      } catch (error) {
        console.warn('[mobile voice] Failed to start native voice session', error);
        logAppEvent?.('mobile_voice_native_session_failed', {
          source: input.source,
          platform: Platform.OS,
          session_id: input.sessionId,
          employee_id: input.employeeId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    },
    [logAppEvent]
  );

  const stopNativeVoiceSession = useCallback(
    async (source: string): Promise<void> => {
      try {
        await MobileVoiceSessionModule?.stopVoiceSession?.();
        logAppEvent?.('mobile_voice_native_session_stopped', {
          source,
          platform: Platform.OS,
        });
      } catch (error) {
        console.warn('[mobile voice] Failed to stop native voice session', error);
      } finally {
        // Reset Expo's mode even when the native module is absent or teardown
        // fails; an ended call must not retain recording/background playback.
        try {
          await setAudioModeAsync({
            allowsRecording: false,
            playsInSilentMode: true,
            shouldPlayInBackground: false,
            interruptionMode: 'mixWithOthers',
          });
        } catch (error) {
          console.warn('[mobile voice] Failed to release native audio mode', error);
        }
      }
    },
    [logAppEvent]
  );

  return {
    startNativeVoiceSession,
    stopNativeVoiceSession,
  };
}

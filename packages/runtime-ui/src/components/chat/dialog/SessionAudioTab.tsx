import { useTypedTranslation } from '@/i18n';

import { memo } from 'react';

import { VoiceMicControl } from '../voice/VoiceMicControl';
import { VoiceOutputControl } from '../voice/VoiceOutputControl';
import type { VoiceControls } from './ChatSessionSettingsDialog';

interface SessionAudioTabProps {
  voiceControls?: VoiceControls;
}

export const SessionAudioTab = memo(function SessionAudioTab({
  voiceControls,
}: SessionAudioTabProps) {
  const { t } = useTypedTranslation();

  if (!voiceControls) {
    return (
      <div className="px-3 py-2 text-[11px] sm:text-xs text-slate-500">
        {t('common.sessionSettings.unavailable')}
      </div>
    );
  }

  const handleTtsVolumeChange = (value: number) => {
    const clamped = Math.min(1, Math.max(0, value));
    voiceControls.onTtsVolumeChange(clamped);
  };

  return (
    <div className="space-y-2 text-xs sm:text-sm">
      <div className="flex items-center justify-between gap-3 px-3 py-2 border-b border-slate-800/50">
        <span className="text-[11px] sm:text-xs text-slate-400 shrink-0">Microphone</span>
        <VoiceMicControl
          isVoiceMode={voiceControls.isVoiceMode}
          isMicMuted={voiceControls.isMicMuted}
          recordingState={voiceControls.recordingState}
          micAudioLevel={voiceControls.micAudioLevel}
          isWakeWordListening={voiceControls.isWakeWordListening}
          isApprovalListening={voiceControls.isApprovalListening}
          selectedAudioDeviceId={voiceControls.selectedAudioDeviceId}
          onSelectDevice={voiceControls.onSelectDevice}
          onToggle={voiceControls.onToggleMic}
          enableDeviceMenu
        />
      </div>
      <div className="flex items-center justify-between gap-3 px-3 py-2 border-b border-slate-800/50">
        <span className="text-[11px] sm:text-xs text-slate-400 shrink-0">Speaker</span>
        <div className="flex items-center gap-2 ml-auto">
          <input
            type="range"
            min={0}
            max={100}
            step={1}
            value={Math.round(voiceControls.ttsVolume * 100)}
            onChange={event => handleTtsVolumeChange(Number(event.target.value) / 100)}
            className="w-24 accent-sky-400"
          />
          <span className="text-[11px] text-slate-400 w-10 text-right">
            {Math.round(voiceControls.ttsVolume * 100)}%
          </span>
          <VoiceOutputControl
            volume={voiceControls.ttsVolume}
            onVolumeChange={handleTtsVolumeChange}
            selectedAudioOutputDeviceId={voiceControls.selectedAudioOutputDeviceId}
            onSelectAudioOutputDevice={voiceControls.onSelectAudioOutputDevice}
            enableDeviceMenu
            showVolumeSlider={false}
          />
        </div>
      </div>
      {!voiceControls.isVoiceMode ? (
        <div className="px-3 text-[10px] text-slate-500">
          Voice mode is off. Device selections apply when voice mode starts.
        </div>
      ) : null}
    </div>
  );
});

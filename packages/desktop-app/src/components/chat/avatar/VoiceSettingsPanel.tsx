/**
 * VoiceSettingsPanel.tsx
 *
 * Quick voice settings panel for avatar mode.
 * Provides controls for voice speed and personality during conversation.
 */
import { useTypedTranslation } from '@/i18n';
import { useProviderSettingsStore } from '@/stores/providerSettingsStore';

import { memo, useCallback, useEffect, useState } from 'react';

import { Settings, Sparkles, Volume2, X } from 'lucide-react';

type VoicePersonality = 'professional' | 'casual' | 'energetic' | 'calm' | 'empathetic';

const PERSONALITY_KEYS: VoicePersonality[] = [
  'professional',
  'casual',
  'energetic',
  'calm',
  'empathetic',
];

interface VoiceSettingsPanelProps {
  agentId?: string;
}

export const VoiceSettingsPanel = memo(function VoiceSettingsPanel({
  agentId: _agentId,
}: VoiceSettingsPanelProps) {
  const { t } = useTypedTranslation();
  const [isOpen, setIsOpen] = useState(false);
  const [isSaving, setIsSaving] = useState(false);

  // Get current settings from store
  const { ttsSpeed, voicePersonality, refresh } = useProviderSettingsStore();

  // Local state for editing
  const [localSpeed, setLocalSpeed] = useState<number>(ttsSpeed ?? 1.0);
  const [localPersonality, setLocalPersonality] = useState<VoicePersonality>(
    (voicePersonality as VoicePersonality) ?? 'casual'
  );

  // Sync with store when panel opens
  useEffect(() => {
    if (isOpen) {
      setLocalSpeed(ttsSpeed ?? 1.0);
      setLocalPersonality((voicePersonality as VoicePersonality) ?? 'casual');
    }
  }, [isOpen, ttsSpeed, voicePersonality]);

  // Save settings
  const handleSave = useCallback(async () => {
    setIsSaving(true);
    try {
      // Save to backend using fetch (typedApi doesn't support these fields yet)
      const response = await fetch('/api/system/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ttsSpeed: localSpeed,
          voicePersonality: localPersonality,
        }),
      });

      if (!response.ok) {
        throw new Error('Failed to save settings');
      }

      // Refresh store
      await refresh();
      setIsOpen(false);
    } catch (error) {
      console.error('Failed to save voice settings:', error);
    } finally {
      setIsSaving(false);
    }
  }, [localSpeed, localPersonality, refresh]);

  // Handle speed change with debounced save
  const handleSpeedChange = useCallback((newSpeed: number) => {
    setLocalSpeed(newSpeed);
  }, []);

  // Handle personality change
  const handlePersonalityChange = useCallback((personality: VoicePersonality) => {
    setLocalPersonality(personality);
  }, []);

  if (!isOpen) {
    return (
      <button
        onClick={() => setIsOpen(true)}
        className="p-2 rounded-full bg-slate-800/80 hover:bg-slate-700/80 text-slate-300 hover:text-white transition-colors backdrop-blur-sm border border-slate-700/50"
        title={t('common.voiceSettings.title')}
      >
        <Settings size={18} />
      </button>
    );
  }

  return (
    <div className="absolute top-4 right-4 z-50 w-72 bg-slate-900/95 backdrop-blur-md rounded-xl border border-slate-700/50 shadow-2xl overflow-hidden">
      {/* Header */}
      <div className="flex items-center justify-between px-4 py-3 bg-slate-800/50 border-b border-slate-700/50">
        <div className="flex items-center gap-2">
          <Settings size={16} className="text-blue-400" />
          <span className="text-sm font-medium text-white">{t('common.voiceSettings.title')}</span>
        </div>
        <button
          onClick={() => setIsOpen(false)}
          className="p-1 rounded-full hover:bg-slate-700/50 text-slate-400 hover:text-white transition-colors"
        >
          <X size={16} />
        </button>
      </div>

      {/* Content */}
      <div className="p-4 space-y-5">
        {/* Voice Speed */}
        <div>
          <div className="flex items-center justify-between mb-2">
            <div className="flex items-center gap-2">
              <Volume2 size={14} className="text-slate-400" />
              <span className="text-xs font-medium text-slate-300">
                {t('common.voiceSettings.voiceSpeed')}
              </span>
            </div>
            <span className="text-xs text-slate-500">{localSpeed.toFixed(1)}x</span>
          </div>
          <input
            type="range"
            min="0.5"
            max="2.0"
            step="0.1"
            value={localSpeed}
            onChange={e => handleSpeedChange(parseFloat(e.target.value))}
            className="w-full h-2 bg-slate-700 rounded-full appearance-none cursor-pointer
              [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:w-4 [&::-webkit-slider-thumb]:h-4
              [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-blue-500
              [&::-webkit-slider-thumb]:hover:bg-blue-400 [&::-webkit-slider-thumb]:transition-colors"
          />
          <div className="flex justify-between text-[10px] text-slate-500 mt-1">
            <span>{t('common.voiceSettings.slow')}</span>
            <span>{t('common.voiceSettings.normal')}</span>
            <span>{t('common.voiceSettings.fast')}</span>
          </div>
        </div>

        {/* Voice Personality */}
        <div>
          <div className="flex items-center gap-2 mb-2">
            <Sparkles size={14} className="text-slate-400" />
            <span className="text-xs font-medium text-slate-300">
              {t('common.voiceSettings.personality')}
            </span>
          </div>
          <div className="grid grid-cols-1 gap-1.5">
            {PERSONALITY_KEYS.map(value => (
              <button
                key={value}
                onClick={() => handlePersonalityChange(value)}
                className={`flex items-center justify-between px-3 py-2 rounded-lg text-left transition-all
                  ${
                    localPersonality === value
                      ? 'bg-blue-500/20 border border-blue-500/50 text-white'
                      : 'bg-slate-800/50 border border-slate-700/50 text-slate-300 hover:border-slate-600/50'
                  }
                `}
              >
                <div>
                  <div className="text-xs font-medium">
                    {t(`common.voiceSettings.personalities.${value}`)}
                  </div>
                  <div className="text-[10px] text-slate-500">
                    {t(`common.voiceSettings.personalities.${value}Desc`)}
                  </div>
                </div>
                {localPersonality === value && <div className="w-2 h-2 rounded-full bg-blue-500" />}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Footer */}
      <div className="px-4 py-3 bg-slate-800/30 border-t border-slate-700/50">
        <button
          onClick={handleSave}
          disabled={isSaving}
          className="w-full py-2 px-4 rounded-lg text-xs font-medium
            bg-gradient-to-r from-blue-600 to-purple-600 text-white
            hover:from-blue-500 hover:to-purple-500 disabled:opacity-50
            transition-all"
        >
          {isSaving ? t('common.voiceSettings.saving') : t('common.voiceSettings.saveSettings')}
        </button>
      </div>
    </div>
  );
});

export default VoiceSettingsPanel;

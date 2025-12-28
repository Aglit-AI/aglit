import { Dialog } from '@/components/Dialog';
import { GradientButton } from '@/components/GradientButton';
import { useToastStore } from '@/hooks/useToast';
import { useProviderSettingsStore } from '@/stores/providerSettingsStore';
import {
  CustomEndpointConfig,
  createCustomEndpointState,
  type CustomEndpointState,
} from './CustomEndpointConfig';

import { useCallback, useEffect, useState } from 'react';

import {
  AVATAR_MODELS,
  type AvatarModelInfo,
  type STTModelInfo,
  STT_MODELS,
  type TTSModelInfo,
  TTS_MODELS,
} from '@aglit-ai/types';
import {
  Check,
  Loader2,
  Mic,
  Speaker,
  User,
  Globe,
} from 'lucide-react';

interface VoiceProviderSetupDialogProps {
  isOpen: boolean;
  onClose: () => void;
}

type TabType = 'tts' | 'stt' | 'avatar';
type ProviderMode = 'builtin' | 'custom';

export function VoiceProviderSetupDialog({ isOpen, onClose }: VoiceProviderSetupDialogProps) {
  const { addToast } = useToastStore();
  const providerSettings = useProviderSettingsStore();

  const [activeTab, setActiveTab] = useState<TabType>('tts');
  const [isSaving, setIsSaving] = useState(false);

  // TTS state
  const [ttsMode, setTTSMode] = useState<ProviderMode>('builtin');
  const [selectedTTSModel, setSelectedTTSModel] = useState<string>(
    providerSettings.ttsModel ?? 'kokoro-v1.0'
  );
  const [selectedTTSVoice, setSelectedTTSVoice] = useState<string>(
    providerSettings.ttsVoice ?? 'af_heart'
  );
  const [customTTSConfig, setCustomTTSConfig] = useState<CustomEndpointState>(
    createCustomEndpointState()
  );

  // STT state
  const [sttMode, setSTTMode] = useState<ProviderMode>('builtin');
  const [selectedSTTModel, setSelectedSTTModel] = useState<string>(
    providerSettings.sttModel ?? 'base'
  );
  const [customSTTConfig, setCustomSTTConfig] = useState<CustomEndpointState>(
    createCustomEndpointState()
  );

  // Avatar state
  const [selectedAvatarModel, setSelectedAvatarModel] = useState<string>(
    providerSettings.avatarModel ?? 'aglit'
  );

  // Sync state with store when dialog opens
  useEffect(() => {
    if (isOpen) {
      setSelectedTTSModel(providerSettings.ttsModel ?? 'kokoro-v1.0');
      setSelectedTTSVoice(providerSettings.ttsVoice ?? 'af_heart');
      setSelectedSTTModel(providerSettings.sttModel ?? 'base');
      setSelectedAvatarModel(providerSettings.avatarModel ?? 'aglit');
      // Reset custom configs
      setTTSMode('builtin');
      setSTTMode('builtin');
    }
  }, [isOpen, providerSettings]);

  const handleSave = useCallback(async () => {
    setIsSaving(true);
    try {
      // Build the settings object based on mode
      const settings: Record<string, any> = {
        avatarModel: selectedAvatarModel,
      };

      if (ttsMode === 'builtin') {
        settings.ttsProvider = 'kokoro';
        settings.ttsModel = selectedTTSModel;
        settings.ttsVoice = selectedTTSVoice;
        settings.ttsEndpoint = null;
        settings.ttsHeaders = null;
      } else {
        settings.ttsProvider = 'custom';
        settings.ttsEndpoint = customTTSConfig.endpointUrl;
        settings.ttsHeaders = customTTSConfig.headers.map(h => ({
          name: h.name,
          value: h.value,
        }));
        settings.ttsModel = customTTSConfig.selectedModelId;
        settings.ttsVoice = customTTSConfig.selectedVoiceId;
      }

      if (sttMode === 'builtin') {
        settings.sttProvider = 'whisper';
        settings.sttModel = selectedSTTModel;
        settings.sttEndpoint = null;
        settings.sttHeaders = null;
      } else {
        settings.sttProvider = 'custom';
        settings.sttEndpoint = customSTTConfig.endpointUrl;
        settings.sttHeaders = customSTTConfig.headers.map(h => ({
          name: h.name,
          value: h.value,
        }));
        settings.sttModel = customSTTConfig.selectedModelId;
      }

      // TODO: Call API to save settings
      // await typedApi.put('/system/user-settings', { providerSettings: settings });

      addToast('Voice settings saved', 'success');
      onClose();
    } catch (error: any) {
      addToast(`Failed to save voice settings: ${error.message}`, 'error');
    } finally {
      setIsSaving(false);
    }
  }, [
    ttsMode,
    sttMode,
    selectedTTSModel,
    selectedTTSVoice,
    selectedSTTModel,
    selectedAvatarModel,
    customTTSConfig,
    customSTTConfig,
    addToast,
    onClose,
  ]);

  const ttsModels = TTS_MODELS['kokoro'] ?? [];
  const currentTTSModel = ttsModels.find(m => m.id === selectedTTSModel);
  const voices = currentTTSModel?.voices ?? [];

  const sttModels = STT_MODELS['whisper'] ?? [];

  const tabs = [
    { id: 'tts' as TabType, label: 'Text-to-Speech', icon: Speaker },
    { id: 'stt' as TabType, label: 'Speech Recognition', icon: Mic },
    { id: 'avatar' as TabType, label: 'Avatar', icon: User },
  ];

  return (
    <Dialog isOpen={isOpen} onClose={onClose} title="Voice & Avatar Settings" className="max-w-2xl">
      <div className="flex flex-col gap-6">
        {/* Tab navigation */}
        <div className="flex gap-2 border-b border-slate-700 pb-2">
          {tabs.map(tab => {
            const Icon = tab.icon;
            const isActive = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                onClick={() => setActiveTab(tab.id)}
                className={`
                  flex items-center gap-2 px-4 py-2 rounded-t-lg text-sm font-medium
                  transition-colors
                  ${
                    isActive
                      ? 'bg-slate-700 text-white border-b-2 border-blue-500'
                      : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800'
                  }
                `}
              >
                <Icon size={16} />
                {tab.label}
              </button>
            );
          })}
        </div>

        {/* Tab content */}
        <div className="min-h-[300px]">
          {activeTab === 'tts' && (
            <TTSSettings
              mode={ttsMode}
              onModeChange={setTTSMode}
              models={ttsModels}
              selectedModel={selectedTTSModel}
              onSelectModel={setSelectedTTSModel}
              voices={voices}
              selectedVoice={selectedTTSVoice}
              onSelectVoice={setSelectedTTSVoice}
              customConfig={customTTSConfig}
              onCustomConfigChange={setCustomTTSConfig}
            />
          )}

          {activeTab === 'stt' && (
            <STTSettings
              mode={sttMode}
              onModeChange={setSTTMode}
              models={sttModels}
              selectedModel={selectedSTTModel}
              onSelectModel={setSelectedSTTModel}
              customConfig={customSTTConfig}
              onCustomConfigChange={setCustomSTTConfig}
            />
          )}

          {activeTab === 'avatar' && (
            <AvatarSettings
              models={AVATAR_MODELS}
              selectedModel={selectedAvatarModel}
              onSelectModel={setSelectedAvatarModel}
            />
          )}
        </div>

        {/* Actions */}
        <div className="flex justify-end gap-3 pt-4 border-t border-slate-700">
          <button
            onClick={onClose}
            className="px-4 py-2 text-sm text-slate-400 hover:text-white transition-colors"
          >
            Cancel
          </button>
          <GradientButton onClick={handleSave} disabled={isSaving}>
            {isSaving ? (
              <>
                <Loader2 className="animate-spin mr-2" size={16} />
                Saving...
              </>
            ) : (
              'Save Settings'
            )}
          </GradientButton>
        </div>
      </div>
    </Dialog>
  );
}

// Mode Toggle Component
function ModeToggle({
  mode,
  onModeChange,
  builtinLabel,
  customLabel,
}: {
  mode: ProviderMode;
  onModeChange: (mode: ProviderMode) => void;
  builtinLabel: string;
  customLabel: string;
}) {
  return (
    <div className="flex gap-2 mb-4">
      <button
        onClick={() => onModeChange('builtin')}
        className={`
          flex-1 py-2 px-4 rounded-lg text-sm font-medium transition-all
          ${
            mode === 'builtin'
              ? 'bg-blue-500/20 border border-blue-500 text-blue-400'
              : 'bg-slate-800 border border-slate-700 text-slate-400 hover:border-slate-600'
          }
        `}
      >
        {builtinLabel}
      </button>
      <button
        onClick={() => onModeChange('custom')}
        className={`
          flex-1 py-2 px-4 rounded-lg text-sm font-medium transition-all flex items-center justify-center gap-2
          ${
            mode === 'custom'
              ? 'bg-purple-500/20 border border-purple-500 text-purple-400'
              : 'bg-slate-800 border border-slate-700 text-slate-400 hover:border-slate-600'
          }
        `}
      >
        <Globe size={14} />
        {customLabel}
      </button>
    </div>
  );
}

// TTS Settings Component
interface TTSSettingsProps {
  mode: ProviderMode;
  onModeChange: (mode: ProviderMode) => void;
  models: TTSModelInfo[];
  selectedModel: string;
  onSelectModel: (model: string) => void;
  voices: string[];
  selectedVoice: string;
  onSelectVoice: (voice: string) => void;
  customConfig: CustomEndpointState;
  onCustomConfigChange: (config: CustomEndpointState) => void;
}

function TTSSettings({
  mode,
  onModeChange,
  models,
  selectedModel,
  onSelectModel,
  voices,
  selectedVoice,
  onSelectVoice,
  customConfig,
  onCustomConfigChange,
}: TTSSettingsProps) {
  return (
    <div className="space-y-6">
      <ModeToggle
        mode={mode}
        onModeChange={onModeChange}
        builtinLabel="Kokoro (Local)"
        customLabel="Custom Endpoint"
      />

      {mode === 'builtin' ? (
        <>
          <div>
            <h3 className="text-sm font-medium text-slate-300 mb-3">Text-to-Speech Model</h3>
            <p className="text-xs text-slate-500 mb-4">
              Kokoro is a fast, local TTS model that runs on your machine.
            </p>
            <div className="grid grid-cols-2 gap-3">
              {models.map(model => (
                <button
                  key={model.id}
                  onClick={() => onSelectModel(model.id)}
                  className={`
                    p-4 rounded-lg border text-left transition-all
                    ${
                      selectedModel === model.id
                        ? 'border-blue-500 bg-blue-500/10'
                        : 'border-slate-700 hover:border-slate-600 bg-slate-800/50'
                    }
                  `}
                >
                  <div className="flex items-center justify-between">
                    <span className="font-medium text-white">{model.name}</span>
                    {selectedModel === model.id && <Check size={16} className="text-blue-500" />}
                  </div>
                </button>
              ))}
            </div>
          </div>

          {voices.length > 0 && (
            <div>
              <h3 className="text-sm font-medium text-slate-300 mb-3">Voice</h3>
              <div className="grid grid-cols-3 gap-2">
                {voices.map(voice => (
                  <button
                    key={voice}
                    onClick={() => onSelectVoice(voice)}
                    className={`
                      px-3 py-2 rounded-lg border text-sm transition-all
                      ${
                        selectedVoice === voice
                          ? 'border-blue-500 bg-blue-500/10 text-white'
                          : 'border-slate-700 hover:border-slate-600 text-slate-400 hover:text-white'
                      }
                    `}
                  >
                    {voice}
                  </button>
                ))}
              </div>
            </div>
          )}
        </>
      ) : (
        <CustomEndpointConfig
          capability="tts"
          state={customConfig}
          onChange={onCustomConfigChange}
        />
      )}
    </div>
  );
}

// STT Settings Component
interface STTSettingsProps {
  mode: ProviderMode;
  onModeChange: (mode: ProviderMode) => void;
  models: STTModelInfo[];
  selectedModel: string;
  onSelectModel: (model: string) => void;
  customConfig: CustomEndpointState;
  onCustomConfigChange: (config: CustomEndpointState) => void;
}

function STTSettings({
  mode,
  onModeChange,
  models,
  selectedModel,
  onSelectModel,
  customConfig,
  onCustomConfigChange,
}: STTSettingsProps) {
  return (
    <div className="space-y-6">
      <ModeToggle
        mode={mode}
        onModeChange={onModeChange}
        builtinLabel="Whisper (Local)"
        customLabel="Custom Endpoint"
      />

      {mode === 'builtin' ? (
        <div>
          <h3 className="text-sm font-medium text-slate-300 mb-3">Speech Recognition Model</h3>
          <p className="text-xs text-slate-500 mb-4">
            Whisper is a local speech recognition model. Larger models are more accurate but
            slower.
          </p>
          <div className="grid grid-cols-2 gap-3">
            {models.map(model => (
              <button
                key={model.id}
                onClick={() => onSelectModel(model.id)}
                className={`
                  p-4 rounded-lg border text-left transition-all
                  ${
                    selectedModel === model.id
                      ? 'border-blue-500 bg-blue-500/10'
                      : 'border-slate-700 hover:border-slate-600 bg-slate-800/50'
                  }
                `}
              >
                <div className="flex items-center justify-between">
                  <span className="font-medium text-white">{model.name}</span>
                  {selectedModel === model.id && <Check size={16} className="text-blue-500" />}
                </div>
                <p className="text-xs text-slate-500 mt-1">
                  {model.id === 'base' && 'Fast, good for most use cases'}
                  {model.id === 'small' && 'Better accuracy, moderate speed'}
                  {model.id === 'medium' && 'High accuracy, slower'}
                  {model.id === 'large-v3' && 'Best accuracy, requires more resources'}
                </p>
              </button>
            ))}
          </div>
        </div>
      ) : (
        <CustomEndpointConfig
          capability="stt"
          state={customConfig}
          onChange={onCustomConfigChange}
        />
      )}
    </div>
  );
}

// Avatar Settings Component
interface AvatarSettingsProps {
  models: AvatarModelInfo[];
  selectedModel: string;
  onSelectModel: (model: string) => void;
}

function AvatarSettings({ models, selectedModel, onSelectModel }: AvatarSettingsProps) {
  return (
    <div className="space-y-6">
      <div>
        <h3 className="text-sm font-medium text-slate-300 mb-3">Avatar Model</h3>
        <p className="text-xs text-slate-500 mb-4">
          Select a VRM avatar model for voice interactions.
        </p>
        <div className="grid grid-cols-2 gap-4">
          {models.map(model => (
            <button
              key={model.id}
              onClick={() => onSelectModel(model.id)}
              className={`
                p-4 rounded-lg border text-left transition-all
                ${
                  selectedModel === model.id
                    ? 'border-blue-500 bg-blue-500/10'
                    : 'border-slate-700 hover:border-slate-600 bg-slate-800/50'
                }
              `}
            >
              <div className="flex items-center gap-3">
                {/* Avatar preview placeholder */}
                <div className="w-12 h-12 rounded-lg bg-slate-700 flex items-center justify-center">
                  <User size={24} className="text-slate-400" />
                </div>
                <div className="flex-1">
                  <div className="flex items-center justify-between">
                    <span className="font-medium text-white">{model.name}</span>
                    {selectedModel === model.id && <Check size={16} className="text-blue-500" />}
                  </div>
                  <p className="text-xs text-slate-500">{model.path}</p>
                </div>
              </div>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

export default VoiceProviderSetupDialog;

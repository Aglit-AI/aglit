import { Dialog } from '@/components/Dialog';
import { GradientButton } from '@/components/GradientButton';
import { MarkdownRenderer } from '@/components/MarkdownRenderer';
import avatarsDoc from '@/content/models/avatars.md?raw';
import modelSpiDoc from '@/content/models/model-spi.md?raw';
import { useToastStore } from '@/hooks/useToast';
import { useTypedTranslation } from '@/i18n';
import { useProviderSettingsStore } from '@/stores/providerSettingsStore';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import {
  AVATAR_MODELS,
  CARTESIA_VOICE_AGENT_VOICE_IDS,
  type AvatarModelInfo,
  type EndpointCapability,
  type RegisteredEndpoint,
  type STTModelInfo,
  STT_MODELS,
  type TTSModelInfo,
  TTS_MODELS,
} from '@aglit-ai/types';
import { VRM, VRMLoaderPlugin } from '@pixiv/three-vrm';
import { VRMHumanBoneName } from '@pixiv/three-vrm';
import {
  BookOpen,
  Check,
  ExternalLink,
  Globe,
  Loader2,
  Mic,
  Play,
  Plus,
  Square,
  Trash2,
  User,
} from 'lucide-react';
import * as THREE from 'three';
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

import {
  CustomEndpointConfig,
  type CustomEndpointState,
  createCustomEndpointState,
} from './CustomEndpointConfig';

type DialogMode = 'tts' | 'stt' | 'avatar';

interface VoiceProviderSetupDialogProps {
  isOpen: boolean;
  onClose: () => void;
  mode: DialogMode;
}

type ProviderMode = 'builtin' | 'custom';

const DEFAULT_CARTESIA_TTS_MODEL = 'sonic-3.5';
const DEFAULT_CARTESIA_TTS_VOICE = CARTESIA_VOICE_AGENT_VOICE_IDS.masculine;
const DEFAULT_CARTESIA_STT_MODEL = 'ink-whisper';

// Generate a unique ID for new endpoints
function generateEndpointId(): string {
  return `ep_${Date.now().toString(36)}_${Math.random().toString(36).substring(2, 7)}`;
}

// TTS Preview Component
interface TTSPreviewProps {
  voice: string;
}

function TTSPreview({ voice }: TTSPreviewProps) {
  const { t } = useTypedTranslation();
  const [isLoading, setIsLoading] = useState(false);
  const [isPlaying, setIsPlaying] = useState(false);
  const [testText, setTestText] = useState(t('dialogs.voiceSetup.preview.tts.defaultText'));
  const audioContextRef = useRef<AudioContext | null>(null);
  const sourceRef = useRef<AudioBufferSourceNode | null>(null);

  const handleTest = useCallback(async () => {
    if (isPlaying) {
      // Stop playback
      if (sourceRef.current) {
        sourceRef.current.stop();
        sourceRef.current = null;
      }
      setIsPlaying(false);
      return;
    }

    setIsLoading(true);
    try {
      const response = await fetch('/api/system/voice/tts/preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: testText, voice }),
      });

      const data = await response.json();
      if (!data.success) {
        throw new Error(data.error || 'TTS synthesis failed');
      }

      // Decode base64 audio and play
      const audioData = Uint8Array.from(atob(data.audio), c => c.charCodeAt(0));
      const audioBuffer = audioData.buffer;

      if (!audioContextRef.current) {
        audioContextRef.current = new AudioContext();
      }
      const ctx = audioContextRef.current;

      const decodedBuffer = await ctx.decodeAudioData(audioBuffer.slice(0));
      const source = ctx.createBufferSource();
      source.buffer = decodedBuffer;
      source.connect(ctx.destination);
      sourceRef.current = source;

      source.onended = () => {
        setIsPlaying(false);
        sourceRef.current = null;
      };

      source.start();
      setIsPlaying(true);
    } catch (error) {
      console.error('TTS preview failed:', error);
    } finally {
      setIsLoading(false);
    }
  }, [isPlaying, testText, voice]);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      if (sourceRef.current) {
        sourceRef.current.stop();
      }
      if (audioContextRef.current) {
        audioContextRef.current.close();
      }
    };
  }, []);

  return (
    <div className="space-y-3 p-3 bg-slate-800/50 rounded-lg border border-slate-700">
      <h4 className="text-xs font-medium text-slate-400 uppercase tracking-wide">
        {t('dialogs.voiceSetup.preview.tts.testVoice')}
      </h4>
      <textarea
        value={testText}
        onChange={e => setTestText(e.target.value)}
        className="w-full px-3 py-2 text-sm bg-slate-900 border border-slate-600 rounded-lg text-white placeholder-slate-500 focus:outline-none focus:border-blue-500 resize-none"
        rows={2}
        placeholder={t('dialogs.voiceSetup.preview.tts.placeholder')}
      />
      <button
        onClick={handleTest}
        disabled={isLoading || !testText.trim()}
        className={`
          flex items-center justify-center gap-2 w-full px-4 py-2 rounded-lg text-sm font-medium transition-all
          ${
            isPlaying
              ? 'bg-red-500/20 text-red-400 hover:bg-red-500/30'
              : 'bg-blue-500/20 text-blue-400 hover:bg-blue-500/30'
          }
          disabled:opacity-50 disabled:cursor-not-allowed
        `}
      >
        {isLoading ? (
          <Loader2 size={16} className="animate-spin" />
        ) : isPlaying ? (
          <Square size={16} />
        ) : (
          <Play size={16} />
        )}
        {isLoading
          ? t('dialogs.voiceSetup.preview.tts.synthesizing')
          : isPlaying
            ? t('common.action.stop')
            : t('dialogs.voiceSetup.preview.tts.testVoice')}
      </button>
    </div>
  );
}

// STT Preview Component
function STTPreview() {
  const { t } = useTypedTranslation();
  const [isRecording, setIsRecording] = useState(false);
  const [isTranscribing, setIsTranscribing] = useState(false);
  const [transcribedText, setTranscribedText] = useState<string | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);

  const startRecording = useCallback(async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mediaRecorder = new MediaRecorder(stream, { mimeType: 'audio/webm' });
      mediaRecorderRef.current = mediaRecorder;
      chunksRef.current = [];

      mediaRecorder.ondataavailable = e => {
        if (e.data.size > 0) {
          chunksRef.current.push(e.data);
        }
      };

      mediaRecorder.onstop = async () => {
        // Stop all tracks
        stream.getTracks().forEach(track => track.stop());

        if (chunksRef.current.length === 0) return;

        setIsTranscribing(true);
        try {
          const audioBlob = new Blob(chunksRef.current, { type: 'audio/webm' });
          const arrayBuffer = await audioBlob.arrayBuffer();
          // Use chunked conversion to avoid stack overflow with large audio buffers
          const uint8Array = new Uint8Array(arrayBuffer);
          let binaryStr = '';
          const chunkSize = 0x8000; // 32KB chunks
          for (let i = 0; i < uint8Array.length; i += chunkSize) {
            const chunk = uint8Array.subarray(i, Math.min(i + chunkSize, uint8Array.length));
            binaryStr += String.fromCharCode.apply(null, chunk as unknown as number[]);
          }
          const base64Audio = btoa(binaryStr);

          const response = await fetch('/api/system/voice/stt/preview', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ audio: base64Audio, mimeType: 'audio/webm' }),
          });

          const data = await response.json();
          if (data.success) {
            setTranscribedText(data.text || t('dialogs.voiceSetup.preview.stt.noSpeech'));
          } else {
            setTranscribedText(
              t('dialogs.voiceSetup.preview.stt.errorPrefix', { message: String(data.error) })
            );
          }
        } catch (error) {
          console.error('STT preview failed:', error);
          setTranscribedText(t('dialogs.voiceSetup.preview.stt.transcriptionFailed'));
        } finally {
          setIsTranscribing(false);
        }
      };

      mediaRecorder.start();
      setIsRecording(true);
      setTranscribedText(null);

      // Auto-stop after 5 seconds
      setTimeout(() => {
        if (mediaRecorderRef.current?.state === 'recording') {
          mediaRecorderRef.current.stop();
          setIsRecording(false);
        }
      }, 5000);
    } catch (error) {
      console.error('Failed to start recording:', error);
    }
  }, []);

  const stopRecording = useCallback(() => {
    if (mediaRecorderRef.current?.state === 'recording') {
      mediaRecorderRef.current.stop();
      setIsRecording(false);
    }
  }, []);

  return (
    <div className="space-y-3 p-3 bg-slate-800/50 rounded-lg border border-slate-700">
      <h4 className="text-xs font-medium text-slate-400 uppercase tracking-wide">
        {t('dialogs.voiceSetup.preview.stt.testMicrophone')}
      </h4>
      <button
        onClick={isRecording ? stopRecording : startRecording}
        disabled={isTranscribing}
        className={`
          flex items-center justify-center gap-2 w-full px-4 py-2 rounded-lg text-sm font-medium transition-all
          ${
            isRecording
              ? 'bg-red-500/20 text-red-400 hover:bg-red-500/30 animate-pulse'
              : 'bg-blue-500/20 text-blue-400 hover:bg-blue-500/30'
          }
          disabled:opacity-50 disabled:cursor-not-allowed
        `}
      >
        {isTranscribing ? <Loader2 size={16} className="animate-spin" /> : <Mic size={16} />}
        {isTranscribing
          ? t('dialogs.voiceSetup.preview.stt.transcribing')
          : isRecording
            ? t('dialogs.voiceSetup.preview.stt.stopRecording')
            : t('dialogs.voiceSetup.preview.stt.recordAndTranscribe')}
      </button>
      {transcribedText && (
        <div className="p-2 bg-slate-900 rounded border border-slate-600">
          <p className="text-xs text-slate-400 mb-1">
            {t('dialogs.voiceSetup.preview.stt.transcription')}
          </p>
          <p className="text-sm text-white">{transcribedText}</p>
        </div>
      )}
    </div>
  );
}

export function VoiceProviderSetupDialog({ isOpen, onClose, mode }: VoiceProviderSetupDialogProps) {
  const { t } = useTypedTranslation();
  const { addToast } = useToastStore();
  const providerSettings = useProviderSettingsStore();
  const [isSaving, setIsSaving] = useState(false);
  const [showModelSpiDocs, setShowModelSpiDocs] = useState(false);
  const [showAvatarDocs, setShowAvatarDocs] = useState(false);

  // Registered endpoints state (copy to allow local edits)
  const [registeredEndpoints, setRegisteredEndpoints] = useState<RegisteredEndpoint[]>(
    providerSettings.customEndpoints ?? []
  );

  // TTS state
  const [ttsMode, setTTSMode] = useState<ProviderMode>('builtin');
  const [selectedTTSEndpointId, setSelectedTTSEndpointId] = useState<string | null>(
    providerSettings.ttsEndpointId ?? null
  );
  const [selectedTTSModel, setSelectedTTSModel] = useState<string>(
    providerSettings.ttsModel ?? DEFAULT_CARTESIA_TTS_MODEL
  );
  const [selectedTTSVoice, setSelectedTTSVoice] = useState<string>(
    providerSettings.ttsVoice ?? DEFAULT_CARTESIA_TTS_VOICE
  );
  const [customTTSConfig, setCustomTTSConfig] = useState<CustomEndpointState>(
    createCustomEndpointState()
  );
  const [isAddingTTSEndpoint, setIsAddingTTSEndpoint] = useState(false);

  // STT state
  const [sttMode, setSTTMode] = useState<ProviderMode>('builtin');
  const [selectedSTTEndpointId, setSelectedSTTEndpointId] = useState<string | null>(
    providerSettings.sttEndpointId ?? null
  );
  const [selectedSTTModel, setSelectedSTTModel] = useState<string>(
    providerSettings.sttModel ?? DEFAULT_CARTESIA_STT_MODEL
  );
  const [customSTTConfig, setCustomSTTConfig] = useState<CustomEndpointState>(
    createCustomEndpointState()
  );
  const [isAddingSTTEndpoint, setIsAddingSTTEndpoint] = useState(false);

  // Avatar state - only show male/female avatars (filter out aglit and mini)
  const availableAvatarModels = useMemo(
    () => AVATAR_MODELS.filter(m => m.id === 'avatar-sample-a' || m.id === 'avatar-sample-c'),
    []
  );
  const [selectedAvatarModel, setSelectedAvatarModel] = useState<string>(
    providerSettings.avatarModel ?? 'avatar-sample-a'
  );
  const [customAvatarPath, setCustomAvatarPath] = useState<string>(
    providerSettings.customAvatarPath ?? ''
  );

  // Filter endpoints by capability
  const ttsEndpoints = useMemo(
    () => registeredEndpoints.filter(ep => ep.capabilities.includes('tts')),
    [registeredEndpoints]
  );
  const sttEndpoints = useMemo(
    () => registeredEndpoints.filter(ep => ep.capabilities.includes('stt')),
    [registeredEndpoints]
  );

  // Sync state with store when dialog opens
  useEffect(() => {
    if (isOpen) {
      // Load registered endpoints
      setRegisteredEndpoints(providerSettings.customEndpoints ?? []);

      // TTS state
      setSelectedTTSModel(providerSettings.ttsModel ?? DEFAULT_CARTESIA_TTS_MODEL);
      setSelectedTTSVoice(providerSettings.ttsVoice ?? DEFAULT_CARTESIA_TTS_VOICE);
      setSelectedTTSEndpointId(providerSettings.ttsEndpointId ?? null);
      setTTSMode(providerSettings.ttsProvider === 'custom' ? 'custom' : 'builtin');
      setIsAddingTTSEndpoint(false);
      setCustomTTSConfig(createCustomEndpointState());

      // STT state
      setSelectedSTTModel(providerSettings.sttModel ?? DEFAULT_CARTESIA_STT_MODEL);
      setSelectedSTTEndpointId(providerSettings.sttEndpointId ?? null);
      setSTTMode(providerSettings.sttProvider === 'custom' ? 'custom' : 'builtin');
      setIsAddingSTTEndpoint(false);
      setCustomSTTConfig(createCustomEndpointState());

      // Avatar state
      setSelectedAvatarModel(providerSettings.avatarModel ?? 'avatar-sample-a');
      setCustomAvatarPath(providerSettings.customAvatarPath ?? '');
    }
  }, [isOpen, providerSettings]);

  // Register a new endpoint
  const handleRegisterEndpoint = useCallback(
    (capability: EndpointCapability, config: CustomEndpointState, name?: string) => {
      if (!config.isConnected || !config.endpointUrl) return null;

      const newEndpoint: RegisteredEndpoint = {
        id: generateEndpointId(),
        name: name || config.providerName || 'Custom Endpoint',
        endpointUrl: config.endpointUrl,
        capabilities: [capability],
        headers: config.headers.map(h => ({
          name: h.name,
          value: h.value,
          isSecret: h.isSecret,
        })),
        providerName: config.providerName,
        models: {
          [capability]: config.models.map(m => ({
            id: m.id,
            displayName: m.displayName,
            voices: m.voices,
          })),
        },
        createdAt: new Date().toISOString(),
        lastVerifiedAt: new Date().toISOString(),
        isHealthy: true,
      };

      setRegisteredEndpoints(prev => [...prev, newEndpoint]);
      return newEndpoint.id;
    },
    []
  );

  // Remove a registered endpoint
  const handleRemoveEndpoint = useCallback(
    (endpointId: string) => {
      setRegisteredEndpoints(prev => prev.filter(ep => ep.id !== endpointId));
      // Clear selection if removing currently selected endpoint
      if (selectedTTSEndpointId === endpointId) {
        setSelectedTTSEndpointId(null);
      }
      if (selectedSTTEndpointId === endpointId) {
        setSelectedSTTEndpointId(null);
      }
    },
    [selectedTTSEndpointId, selectedSTTEndpointId]
  );

  const handleSave = useCallback(async () => {
    setIsSaving(true);
    try {
      // Handle adding new endpoints if in "add" mode
      let finalTTSEndpointId = selectedTTSEndpointId;
      let finalSTTEndpointId = selectedSTTEndpointId;
      let finalEndpoints = [...registeredEndpoints];

      // If adding a new TTS endpoint, register it first
      if (ttsMode === 'custom' && isAddingTTSEndpoint && customTTSConfig.isConnected) {
        const newId = handleRegisterEndpoint('tts', customTTSConfig);
        if (newId) {
          finalTTSEndpointId = newId;
          const newEndpoint: RegisteredEndpoint = {
            id: newId,
            name: customTTSConfig.providerName || 'Custom TTS',
            endpointUrl: customTTSConfig.endpointUrl,
            capabilities: ['tts'],
            headers: customTTSConfig.headers.map(h => ({
              name: h.name,
              value: h.value,
              isSecret: h.isSecret,
            })),
            providerName: customTTSConfig.providerName,
            models: {
              tts: customTTSConfig.models.map(m => ({
                id: m.id,
                displayName: m.displayName,
                voices: m.voices,
              })),
            },
            createdAt: new Date().toISOString(),
            lastVerifiedAt: new Date().toISOString(),
            isHealthy: true,
          };
          finalEndpoints = [...finalEndpoints, newEndpoint];
        }
      }

      // If adding a new STT endpoint, register it first
      if (sttMode === 'custom' && isAddingSTTEndpoint && customSTTConfig.isConnected) {
        const newId = handleRegisterEndpoint('stt', customSTTConfig);
        if (newId) {
          finalSTTEndpointId = newId;
          const newEndpoint: RegisteredEndpoint = {
            id: newId,
            name: customSTTConfig.providerName || 'Custom STT',
            endpointUrl: customSTTConfig.endpointUrl,
            capabilities: ['stt'],
            headers: customSTTConfig.headers.map(h => ({
              name: h.name,
              value: h.value,
              isSecret: h.isSecret,
            })),
            providerName: customSTTConfig.providerName,
            models: {
              stt: customSTTConfig.models.map(m => ({
                id: m.id,
                displayName: m.displayName,
              })),
            },
            createdAt: new Date().toISOString(),
            lastVerifiedAt: new Date().toISOString(),
            isHealthy: true,
          };
          finalEndpoints = [...finalEndpoints, newEndpoint];
        }
      }

      // Build the settings object
      const settings: Record<string, any> = {
        avatarModel: selectedAvatarModel,
        customAvatarPath: customAvatarPath.trim() || undefined,
        customEndpoints: finalEndpoints,
      };

      // TTS settings
      if (ttsMode === 'builtin') {
        settings.ttsProvider = 'cartesia';
        settings.ttsModel = selectedTTSModel;
        settings.ttsVoice = selectedTTSVoice;
        settings.ttsEndpointId = null;
      } else {
        settings.ttsProvider = 'custom';
        settings.ttsEndpointId = finalTTSEndpointId;
        // Get model/voice from selected endpoint
        const selectedEndpoint = finalEndpoints.find(ep => ep.id === finalTTSEndpointId);
        const ttsModels = selectedEndpoint?.models?.tts ?? [];
        settings.ttsModel = ttsModels[0]?.id ?? customTTSConfig.selectedModelId;
        settings.ttsVoice = ttsModels[0]?.voices?.[0]?.id ?? customTTSConfig.selectedVoiceId;
      }

      // STT settings
      if (sttMode === 'builtin') {
        settings.sttProvider = 'cartesia';
        settings.sttModel = selectedSTTModel;
        settings.sttEndpointId = null;
      } else {
        settings.sttProvider = 'custom';
        settings.sttEndpointId = finalSTTEndpointId;
        // Get model from selected endpoint
        const selectedEndpoint = finalEndpoints.find(ep => ep.id === finalSTTEndpointId);
        const sttModels = selectedEndpoint?.models?.stt ?? [];
        settings.sttModel = sttModels[0]?.id ?? customSTTConfig.selectedModelId;
      }

      // TODO: Call API to save settings
      // await typedApi.put('/system/user-settings', { providerSettings: settings });

      addToast(t('dialogs.voiceSetup.toasts.saved'), 'success');
      onClose();
    } catch (error: any) {
      addToast(
        t('dialogs.voiceSetup.toasts.saveFailed', { message: String(error?.message || '') }),
        'error'
      );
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
    selectedTTSEndpointId,
    selectedSTTEndpointId,
    registeredEndpoints,
    customTTSConfig,
    customSTTConfig,
    isAddingTTSEndpoint,
    isAddingSTTEndpoint,
    handleRegisterEndpoint,
    addToast,
    onClose,
  ]);

  const ttsModels = TTS_MODELS['cartesia'] ?? [];
  const currentTTSModel = ttsModels.find(m => m.id === selectedTTSModel);
  const voices = currentTTSModel?.voices ?? [];

  const sttModels = STT_MODELS['cartesia'] ?? [];
  const dialogTitle = useMemo(
    () =>
      mode === 'tts'
        ? t('dialogs.voiceSetup.dialogTitles.tts')
        : mode === 'stt'
          ? t('dialogs.voiceSetup.dialogTitles.stt')
          : t('dialogs.voiceSetup.dialogTitles.avatar'),
    [mode, t]
  );

  return (
    <Dialog isOpen={isOpen} onClose={onClose} title={dialogTitle} className="max-w-2xl">
      <div className="flex flex-col gap-6">
        {/* Content based on mode */}
        <div className="min-h-[200px]">
          {mode === 'tts' && (
            <TTSSettings
              mode={ttsMode}
              onModeChange={setTTSMode}
              models={ttsModels}
              selectedModel={selectedTTSModel}
              onSelectModel={setSelectedTTSModel}
              voices={voices}
              selectedVoice={selectedTTSVoice}
              onSelectVoice={setSelectedTTSVoice}
              registeredEndpoints={ttsEndpoints}
              selectedEndpointId={selectedTTSEndpointId}
              onSelectEndpoint={setSelectedTTSEndpointId}
              onRemoveEndpoint={handleRemoveEndpoint}
              isAddingEndpoint={isAddingTTSEndpoint}
              onToggleAddEndpoint={setIsAddingTTSEndpoint}
              customConfig={customTTSConfig}
              onCustomConfigChange={setCustomTTSConfig}
            />
          )}

          {mode === 'stt' && (
            <STTSettings
              mode={sttMode}
              onModeChange={setSTTMode}
              models={sttModels}
              selectedModel={selectedSTTModel}
              onSelectModel={setSelectedSTTModel}
              registeredEndpoints={sttEndpoints}
              selectedEndpointId={selectedSTTEndpointId}
              onSelectEndpoint={setSelectedSTTEndpointId}
              onRemoveEndpoint={handleRemoveEndpoint}
              isAddingEndpoint={isAddingSTTEndpoint}
              onToggleAddEndpoint={setIsAddingSTTEndpoint}
              customConfig={customSTTConfig}
              onCustomConfigChange={setCustomSTTConfig}
            />
          )}

          {mode === 'avatar' && (
            <AvatarSettings
              models={availableAvatarModels}
              selectedModel={selectedAvatarModel}
              onSelectModel={setSelectedAvatarModel}
              customPath={customAvatarPath}
              onCustomPathChange={setCustomAvatarPath}
            />
          )}
        </div>

        {/* Actions */}
        <div className="flex justify-between items-center pt-4 border-t border-slate-700">
          <button
            onClick={() =>
              mode === 'avatar' ? setShowAvatarDocs(true) : setShowModelSpiDocs(true)
            }
            className="flex items-center gap-2 px-3 py-2 text-xs text-slate-400 hover:text-blue-400 transition-colors"
          >
            <BookOpen size={14} />
            {mode === 'avatar' ? t('settings.avatarDocs') : t('settings.modelSpiDocs')}
          </button>
          <div className="flex gap-3">
            <button
              onClick={onClose}
              className="px-4 py-2 text-sm text-slate-400 hover:text-white transition-colors"
            >
              {t('common.action.cancel')}
            </button>
            <GradientButton onClick={handleSave} disabled={isSaving}>
              {isSaving ? (
                <>
                  <Loader2 className="animate-spin mr-2" size={16} />
                  {t('common.status.saving')}
                </>
              ) : (
                t('common.action.save')
              )}
            </GradientButton>
          </div>
        </div>
      </div>

      {/* Model SPI Documentation Dialog */}
      <Dialog
        isOpen={showModelSpiDocs}
        onClose={() => setShowModelSpiDocs(false)}
        title={t('dialogs.voiceSetup.customEndpointDocs')}
        maxWidth="4xl"
      >
        <div className="max-h-[70vh] overflow-y-auto px-4 pb-6 sm:px-6">
          <MarkdownRenderer content={modelSpiDoc} />
        </div>
      </Dialog>

      {/* Avatar Documentation Dialog */}
      <Dialog
        isOpen={showAvatarDocs}
        onClose={() => setShowAvatarDocs(false)}
        title={t('dialogs.voiceSetup.avatarDocs')}
        maxWidth="4xl"
      >
        <div className="max-h-[70vh] overflow-y-auto px-4 pb-6 sm:px-6">
          <MarkdownRenderer content={avatarsDoc} />
        </div>
      </Dialog>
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
  // Multi-endpoint support
  registeredEndpoints: RegisteredEndpoint[];
  selectedEndpointId: string | null;
  onSelectEndpoint: (id: string | null) => void;
  onRemoveEndpoint: (id: string) => void;
  isAddingEndpoint: boolean;
  onToggleAddEndpoint: (adding: boolean) => void;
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
  registeredEndpoints,
  selectedEndpointId,
  onSelectEndpoint,
  onRemoveEndpoint,
  isAddingEndpoint,
  onToggleAddEndpoint,
  customConfig,
  onCustomConfigChange,
}: TTSSettingsProps) {
  const { t } = useTypedTranslation();
  return (
    <div className="space-y-6">
      <ModeToggle
        mode={mode}
        onModeChange={onModeChange}
        builtinLabel={t('dialogs.voiceSetup.tts.builtinLabel')}
        customLabel={t('dialogs.voiceSetup.shared.customEndpointLabel')}
      />

      {mode === 'builtin' ? (
        <>
          <div>
            <h3 className="text-sm font-medium text-slate-300 mb-3">
              {t('dialogs.voiceSetup.tts.modelTitle')}
            </h3>
            <p className="text-xs text-slate-500 mb-4">
              {t('dialogs.voiceSetup.tts.modelDescription')}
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
              <h3 className="text-sm font-medium text-slate-300 mb-3">
                {t('dialogs.voiceSetup.tts.voiceTitle')}
              </h3>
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

          {/* TTS Preview */}
          <TTSPreview voice={selectedVoice} />
        </>
      ) : (
        <div className="space-y-4">
          {/* Registered Endpoints List */}
          {registeredEndpoints.length > 0 && !isAddingEndpoint && (
            <div>
              <h3 className="text-sm font-medium text-slate-300 mb-3">
                {t('dialogs.voiceSetup.tts.selectEndpoint')}
              </h3>
              <div className="space-y-2">
                {registeredEndpoints.map(endpoint => (
                  <div
                    key={endpoint.id}
                    className={`
                      flex items-center justify-between p-3 rounded-lg border transition-all cursor-pointer
                      ${
                        selectedEndpointId === endpoint.id
                          ? 'border-purple-500 bg-purple-500/10'
                          : 'border-slate-700 hover:border-slate-600 bg-slate-800/50'
                      }
                    `}
                    onClick={() => onSelectEndpoint(endpoint.id)}
                  >
                    <div className="flex items-center gap-3">
                      <Globe size={16} className="text-purple-400" />
                      <div>
                        <div className="font-medium text-white text-sm">{endpoint.name}</div>
                        <div className="text-xs text-slate-500">{endpoint.endpointUrl}</div>
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      {selectedEndpointId === endpoint.id && (
                        <Check size={16} className="text-purple-500" />
                      )}
                      <button
                        onClick={e => {
                          e.stopPropagation();
                          onRemoveEndpoint(endpoint.id);
                        }}
                        className="p-1.5 hover:bg-red-500/20 text-slate-400 hover:text-red-400 rounded transition-colors"
                        title={t('dialogs.voiceSetup.removeEndpoint')}
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Add New Endpoint Button or Form */}
          {!isAddingEndpoint ? (
            <button
              onClick={() => onToggleAddEndpoint(true)}
              className="w-full flex items-center justify-center gap-2 p-3 border border-dashed border-slate-600 hover:border-purple-500 rounded-lg text-slate-400 hover:text-purple-400 transition-colors"
            >
              <Plus size={16} />
              {t('dialogs.voiceSetup.tts.addEndpoint')}
            </button>
          ) : (
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-medium text-slate-300">
                  {t('dialogs.voiceSetup.shared.configureNewEndpoint')}
                </h3>
                {registeredEndpoints.length > 0 && (
                  <button
                    onClick={() => onToggleAddEndpoint(false)}
                    className="text-xs text-slate-400 hover:text-white"
                  >
                    {t('common.action.cancel')}
                  </button>
                )}
              </div>
              <CustomEndpointConfig
                capability="tts"
                state={customConfig}
                onChange={onCustomConfigChange}
              />
            </div>
          )}
        </div>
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
  // Multi-endpoint support
  registeredEndpoints: RegisteredEndpoint[];
  selectedEndpointId: string | null;
  onSelectEndpoint: (id: string | null) => void;
  onRemoveEndpoint: (id: string) => void;
  isAddingEndpoint: boolean;
  onToggleAddEndpoint: (adding: boolean) => void;
  customConfig: CustomEndpointState;
  onCustomConfigChange: (config: CustomEndpointState) => void;
}

function STTSettings({
  mode,
  onModeChange,
  models,
  selectedModel,
  onSelectModel,
  registeredEndpoints,
  selectedEndpointId,
  onSelectEndpoint,
  onRemoveEndpoint,
  isAddingEndpoint,
  onToggleAddEndpoint,
  customConfig,
  onCustomConfigChange,
}: STTSettingsProps) {
  const { t } = useTypedTranslation();
  return (
    <div className="space-y-6">
      <ModeToggle
        mode={mode}
        onModeChange={onModeChange}
        builtinLabel={t('dialogs.voiceSetup.stt.builtinLabel')}
        customLabel={t('dialogs.voiceSetup.shared.customEndpointLabel')}
      />

      {mode === 'builtin' ? (
        <div>
          <h3 className="text-sm font-medium text-slate-300 mb-3">
            {t('dialogs.voiceSetup.stt.modelTitle')}
          </h3>
          <p className="text-xs text-slate-500 mb-4">
            {t('dialogs.voiceSetup.stt.modelDescription')}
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
                  {model.id === 'base' && t('dialogs.voiceSetup.stt.modelHints.base')}
                  {model.id === 'small' && t('dialogs.voiceSetup.stt.modelHints.small')}
                  {model.id === 'medium' && t('dialogs.voiceSetup.stt.modelHints.medium')}
                  {model.id === 'large-v3' && t('dialogs.voiceSetup.stt.modelHints.largeV3')}
                </p>
              </button>
            ))}
          </div>

          {/* STT Preview */}
          <STTPreview />
        </div>
      ) : (
        <div className="space-y-4">
          {/* Registered Endpoints List */}
          {registeredEndpoints.length > 0 && !isAddingEndpoint && (
            <div>
              <h3 className="text-sm font-medium text-slate-300 mb-3">
                {t('dialogs.voiceSetup.stt.selectEndpoint')}
              </h3>
              <div className="space-y-2">
                {registeredEndpoints.map(endpoint => (
                  <div
                    key={endpoint.id}
                    className={`
                      flex items-center justify-between p-3 rounded-lg border transition-all cursor-pointer
                      ${
                        selectedEndpointId === endpoint.id
                          ? 'border-purple-500 bg-purple-500/10'
                          : 'border-slate-700 hover:border-slate-600 bg-slate-800/50'
                      }
                    `}
                    onClick={() => onSelectEndpoint(endpoint.id)}
                  >
                    <div className="flex items-center gap-3">
                      <Globe size={16} className="text-purple-400" />
                      <div>
                        <div className="font-medium text-white text-sm">{endpoint.name}</div>
                        <div className="text-xs text-slate-500">{endpoint.endpointUrl}</div>
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      {selectedEndpointId === endpoint.id && (
                        <Check size={16} className="text-purple-500" />
                      )}
                      <button
                        onClick={e => {
                          e.stopPropagation();
                          onRemoveEndpoint(endpoint.id);
                        }}
                        className="p-1.5 hover:bg-red-500/20 text-slate-400 hover:text-red-400 rounded transition-colors"
                        title={t('dialogs.voiceSetup.removeEndpoint')}
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Add New Endpoint Button or Form */}
          {!isAddingEndpoint ? (
            <button
              onClick={() => onToggleAddEndpoint(true)}
              className="w-full flex items-center justify-center gap-2 p-3 border border-dashed border-slate-600 hover:border-purple-500 rounded-lg text-slate-400 hover:text-purple-400 transition-colors"
            >
              <Plus size={16} />
              {t('dialogs.voiceSetup.stt.addEndpoint')}
            </button>
          ) : (
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-medium text-slate-300">
                  {t('dialogs.voiceSetup.shared.configureNewEndpoint')}
                </h3>
                {registeredEndpoints.length > 0 && (
                  <button
                    onClick={() => onToggleAddEndpoint(false)}
                    className="text-xs text-slate-400 hover:text-white"
                  >
                    {t('common.action.cancel')}
                  </button>
                )}
              </div>
              <CustomEndpointConfig
                capability="stt"
                state={customConfig}
                onChange={onCustomConfigChange}
              />
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// Mixamo to VRM bone mapping for animation conversion
const MIXAMO_VRM_RIG_MAP: Record<string, string> = {
  mixamorigHips: 'hips',
  mixamorigSpine: 'spine',
  mixamorigSpine1: 'chest',
  mixamorigSpine2: 'upperChest',
  mixamorigNeck: 'neck',
  mixamorigHead: 'head',
  mixamorigLeftShoulder: 'leftShoulder',
  mixamorigLeftArm: 'leftUpperArm',
  mixamorigLeftForeArm: 'leftLowerArm',
  mixamorigLeftHand: 'leftHand',
  mixamorigRightShoulder: 'rightShoulder',
  mixamorigRightArm: 'rightUpperArm',
  mixamorigRightForeArm: 'rightLowerArm',
  mixamorigRightHand: 'rightHand',
  mixamorigLeftUpLeg: 'leftUpperLeg',
  mixamorigLeftLeg: 'leftLowerLeg',
  mixamorigLeftFoot: 'leftFoot',
  mixamorigLeftToeBase: 'leftToes',
  mixamorigRightUpLeg: 'rightUpperLeg',
  mixamorigRightLeg: 'rightLowerLeg',
  mixamorigRightFoot: 'rightFoot',
  mixamorigRightToeBase: 'rightToes',
};

// Convert Mixamo FBX animation to VRM-compatible clip
function convertMixamoToVRM(fbxAsset: THREE.Group, vrm: VRM): THREE.AnimationClip | null {
  const clip =
    THREE.AnimationClip.findByName(fbxAsset.animations, 'mixamo.com') || fbxAsset.animations[0];
  if (!clip) return null;

  const tracks: THREE.KeyframeTrack[] = [];
  const isVrm0 = vrm.meta?.metaVersion !== '1';

  clip.tracks.forEach(track => {
    const trackSplitted = track.name.split('.');
    const mixamoRigName = trackSplitted[0];
    const vrmBoneName = MIXAMO_VRM_RIG_MAP[mixamoRigName];
    if (!vrmBoneName) return;

    const vrmBoneNode = vrm.humanoid?.getNormalizedBoneNode(vrmBoneName as VRMHumanBoneName);
    const vrmNodeName = vrmBoneNode?.name;
    const mixamoRigNode = fbxAsset.getObjectByName(mixamoRigName);

    if (!vrmNodeName || !mixamoRigNode) return;

    const propertyName = trackSplitted[1];

    if (track instanceof THREE.QuaternionKeyframeTrack) {
      const values = track.values.map((v, i) => (isVrm0 ? -v : v) * (i % 2 === 0 ? -1 : 1));
      const newTrack = new THREE.QuaternionKeyframeTrack(
        `${vrmNodeName}.${propertyName}`,
        [...track.times],
        values
      );
      tracks.push(newTrack);
    } else if (track instanceof THREE.VectorKeyframeTrack && propertyName === 'position') {
      const scale = 0.01;
      const values = track.values.map(v => v * scale);
      const newTrack = new THREE.VectorKeyframeTrack(
        `${vrmNodeName}.${propertyName}`,
        [...track.times],
        values
      );
      tracks.push(newTrack);
    }
  });

  return new THREE.AnimationClip('idle', clip.duration, tracks);
}

// VRM Avatar Preview Component
interface VRMAvatarPreviewProps {
  modelPath: string;
}

function VRMAvatarPreview({ modelPath }: VRMAvatarPreviewProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
  const sceneRef = useRef<THREE.Scene | null>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const vrmRef = useRef<VRM | null>(null);
  const mixerRef = useRef<THREE.AnimationMixer | null>(null);
  const clockRef = useRef<THREE.Clock>(new THREE.Clock());
  const animationIdRef = useRef<number | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    // Initialize Three.js scene
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x1e293b); // slate-800
    sceneRef.current = scene;

    const camera = new THREE.PerspectiveCamera(
      30,
      container.clientWidth / container.clientHeight,
      0.1,
      100
    );
    camera.position.set(0, 1.2, 2.5);
    camera.lookAt(0, 1, 0);
    cameraRef.current = camera;

    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setSize(container.clientWidth, container.clientHeight);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    container.appendChild(renderer.domElement);
    rendererRef.current = renderer;

    // Lighting
    const ambientLight = new THREE.AmbientLight(0xffffff, 0.6);
    scene.add(ambientLight);

    const directionalLight = new THREE.DirectionalLight(0xffffff, 0.8);
    directionalLight.position.set(2, 3, 2);
    scene.add(directionalLight);

    const fillLight = new THREE.DirectionalLight(0x88ccff, 0.3);
    fillLight.position.set(-2, 1, -1);
    scene.add(fillLight);

    // Animation loop
    const clock = clockRef.current;
    const animate = () => {
      animationIdRef.current = requestAnimationFrame(animate);
      const delta = clock.getDelta();
      if (mixerRef.current) {
        mixerRef.current.update(delta);
      }
      if (vrmRef.current) {
        vrmRef.current.update(delta);
      }
      renderer.render(scene, camera);
    };
    animate();

    // Cleanup
    return () => {
      if (animationIdRef.current) {
        cancelAnimationFrame(animationIdRef.current);
      }
      if (rendererRef.current && container) {
        container.removeChild(rendererRef.current.domElement);
        rendererRef.current.dispose();
      }
      if (mixerRef.current) {
        mixerRef.current.stopAllAction();
        mixerRef.current = null;
      }
      if (vrmRef.current) {
        const vrm = vrmRef.current;
        vrm.scene.traverse(obj => {
          if (obj instanceof THREE.Mesh) {
            obj.geometry?.dispose();
            if (Array.isArray(obj.material)) {
              obj.material.forEach(m => m.dispose());
            } else {
              obj.material?.dispose();
            }
          }
        });
      }
    };
  }, []);

  // Load VRM model and idle animation when path changes
  useEffect(() => {
    const scene = sceneRef.current;
    if (!scene) return;

    setIsLoading(true);

    // Clean up old resources
    if (mixerRef.current) {
      mixerRef.current.stopAllAction();
      mixerRef.current = null;
    }
    if (vrmRef.current) {
      scene.remove(vrmRef.current.scene);
      vrmRef.current = null;
    }

    const loader = new GLTFLoader();
    loader.register(parser => new VRMLoaderPlugin(parser));

    // Use the path directly - modelPath already has leading slash (e.g., /models/AvatarSample_A.vrm)
    loader.load(
      modelPath,
      gltf => {
        const vrm = gltf.userData.vrm as VRM;
        if (vrm) {
          vrm.scene.rotation.y = Math.PI; // Face camera
          scene.add(vrm.scene);
          vrmRef.current = vrm;

          // Load idle animation
          const fbxLoader = new FBXLoader();
          fbxLoader.load(
            '/models/idle.fbx',
            fbx => {
              const clip = convertMixamoToVRM(fbx, vrm);
              if (clip) {
                const mixer = new THREE.AnimationMixer(vrm.scene);
                mixerRef.current = mixer;
                const action = mixer.clipAction(clip);
                action.play();
              }
              setIsLoading(false);
            },
            undefined,
            () => {
              // Animation load failed, still show static avatar
              setIsLoading(false);
            }
          );
        } else {
          setIsLoading(false);
        }
      },
      undefined,
      error => {
        console.error('Failed to load VRM:', error);
        setIsLoading(false);
      }
    );
  }, [modelPath]);

  return (
    <div className="relative w-full h-full rounded-xl overflow-hidden bg-slate-800">
      <div ref={containerRef} className="w-full h-full" />
      {isLoading && (
        <div className="absolute inset-0 flex items-center justify-center bg-slate-800/80">
          <Loader2 size={24} className="animate-spin text-blue-400" />
        </div>
      )}
    </div>
  );
}

// Avatar Settings Component
interface AvatarSettingsProps {
  models: AvatarModelInfo[];
  selectedModel: string;
  onSelectModel: (model: string) => void;
  customPath: string;
  onCustomPathChange: (path: string) => void;
}

function AvatarSettings({
  models,
  selectedModel,
  onSelectModel,
  customPath,
  onCustomPathChange,
}: AvatarSettingsProps) {
  const { t } = useTypedTranslation();
  // Display names for a cleaner UI
  const getDisplayName = (id: string) => {
    if (id === 'avatar-sample-a') return t('dialogs.voiceSetup.avatar.preset.female');
    if (id === 'avatar-sample-c') return t('dialogs.voiceSetup.avatar.preset.male');
    return id;
  };

  const selectedModelInfo = models.find(m => m.id === selectedModel);
  // Use custom path for preview if provided, otherwise use selected model's path
  const previewPath = customPath.trim() || selectedModelInfo?.path || '/models/AvatarSample_A.vrm';

  return (
    <div className="flex gap-6">
      {/* Left side - Selection */}
      <div className="flex-1 space-y-4">
        <div>
          <h3 className="text-sm font-medium text-slate-300 mb-2">
            {t('dialogs.voiceSetup.avatar.modelTitle')}
          </h3>
          <p className="text-xs text-slate-500 mb-4">
            {t('dialogs.voiceSetup.avatar.modelDescription')}
          </p>
          <div className="space-y-2">
            {models.map(model => (
              <button
                key={model.id}
                onClick={() => {
                  onSelectModel(model.id);
                  onCustomPathChange(''); // Clear custom path when selecting a preset
                }}
                className={`
                  w-full p-3 rounded-xl border text-left transition-all
                  ${
                    selectedModel === model.id && !customPath.trim()
                      ? 'border-blue-500 bg-blue-500/10'
                      : 'border-slate-700 hover:border-slate-600 bg-slate-800/50'
                  }
                `}
              >
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-3">
                    <div className="w-10 h-10 rounded-full bg-slate-700 flex items-center justify-center">
                      <User size={20} className="text-slate-400" />
                    </div>
                    <div>
                      <span className="font-medium text-white">{getDisplayName(model.id)}</span>
                      <p className="text-xs text-slate-500">
                        {t('dialogs.voiceSetup.avatar.casualStyle')}
                      </p>
                    </div>
                  </div>
                  {selectedModel === model.id && !customPath.trim() && (
                    <Check size={16} className="text-blue-500" />
                  )}
                </div>
              </button>
            ))}
          </div>
        </div>

        {/* Custom VRM Path */}
        <div className="space-y-2">
          <h3 className="text-sm font-medium text-slate-300">
            {t('dialogs.voiceSetup.avatar.customPathTitle')}
          </h3>
          <p className="text-xs text-slate-500">
            {t('dialogs.voiceSetup.avatar.customPathDescription')}
          </p>
          <input
            type="text"
            value={customPath}
            onChange={e => onCustomPathChange(e.target.value)}
            placeholder={t('dialogs.voiceSetup.avatar.customPathPlaceholder')}
            className="w-full px-3 py-2 text-sm bg-slate-900 border border-slate-600 rounded-lg text-white placeholder-slate-500 focus:outline-none focus:border-blue-500"
          />
        </div>

        {/* Custom Avatars Info */}
        <div className="rounded-xl border border-slate-700 bg-slate-800/30 p-3">
          <p className="text-xs text-slate-400 mb-2">
            {t('dialogs.voiceSetup.avatar.findCustomAvatars')}
          </p>
          <div className="flex flex-wrap gap-1.5">
            <a
              href="https://hub.vroid.com/"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 px-2 py-1 text-[10px] font-medium text-slate-300 hover:text-white bg-slate-700/50 hover:bg-slate-700 rounded transition-colors"
            >
              VRoid Hub
              <ExternalLink size={10} />
            </a>
            <a
              href="https://booth.pm/en/browse/3D%20Models"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 px-2 py-1 text-[10px] font-medium text-slate-300 hover:text-white bg-slate-700/50 hover:bg-slate-700 rounded transition-colors"
            >
              BOOTH
              <ExternalLink size={10} />
            </a>
          </div>
        </div>
      </div>

      {/* Right side - Preview */}
      <div className="w-48 flex flex-col">
        <h3 className="text-sm font-medium text-slate-300 mb-2">
          {t('dialogs.voiceSetup.avatar.previewTitle')}
        </h3>
        <div className="flex-1 min-h-[200px]">
          <VRMAvatarPreview modelPath={previewPath} />
        </div>
      </div>
    </div>
  );
}

export default VoiceProviderSetupDialog;

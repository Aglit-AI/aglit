import { useTypedTranslation } from '@/i18n';

import {
  type CSSProperties,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';

import { ChevronDown, Volume2, VolumeX } from 'lucide-react';

interface VoiceOutputControlProps {
  volume: number;
  onVolumeChange: (value: number) => void;
  selectedAudioOutputDeviceId?: string;
  onSelectAudioOutputDevice?: (deviceId: string) => void;
  /** When true, enumerate audio output devices and show the dropdown */
  enableDeviceMenu?: boolean;
  /** When false, omit volume slider from the menu */
  showVolumeSlider?: boolean;
  className?: string;
}

export function VoiceOutputControl({
  volume,
  onVolumeChange,
  selectedAudioOutputDeviceId,
  onSelectAudioOutputDevice,
  enableDeviceMenu = false,
  showVolumeSlider = true,
  className,
}: VoiceOutputControlProps) {
  const { t } = useTypedTranslation();
  const [showOutputMenu, setShowOutputMenu] = useState(false);
  const [audioOutputs, setAudioOutputs] = useState<Array<{ deviceId: string; label: string }>>([]);
  const outputMenuRef = useRef<HTMLDivElement>(null);
  const outputButtonRef = useRef<HTMLButtonElement>(null);
  const [menuStyle, setMenuStyle] = useState<CSSProperties | null>(null);

  const loadAudioOutputs = useMemo(
    () => async () => {
      try {
        if (navigator.mediaDevices?.getUserMedia) {
          await navigator.mediaDevices.getUserMedia({ audio: true }).then(stream => {
            stream.getTracks().forEach(track => track.stop());
          });
        }
        const allDevices = await navigator.mediaDevices.enumerateDevices();
        const outputs = allDevices
          .filter(d => d.kind === 'audiooutput')
          .map(d => ({
            deviceId: d.deviceId || 'default',
            label:
              d.label ||
              (d.deviceId === 'communications'
                ? t('chat.voiceControls.output.communications')
                : d.deviceId === 'default'
                  ? t('chat.voiceControls.output.systemDefault')
                  : t('chat.voiceControls.output.speakerWithId', {
                      shortId: d.deviceId.substring(0, 8),
                    })),
          }));

        const unique = new Map<string, { deviceId: string; label: string }>();
        outputs.forEach(device => {
          if (!unique.has(device.deviceId)) {
            unique.set(device.deviceId, device);
          }
        });
        if (!unique.has('default')) {
          unique.set('default', {
            deviceId: 'default',
            label: t('chat.voiceControls.output.systemDefault'),
          });
        }
        setAudioOutputs(Array.from(unique.values()));
      } catch (error) {
        console.error('Failed to enumerate audio output devices:', error);
      }
    },
    [t]
  );

  useEffect(() => {
    if (!showOutputMenu) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (
        outputMenuRef.current &&
        !outputMenuRef.current.contains(e.target as Node) &&
        outputButtonRef.current &&
        !outputButtonRef.current.contains(e.target as Node)
      ) {
        setShowOutputMenu(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [showOutputMenu]);

  const updateMenuPosition = useCallback(() => {
    const button = outputButtonRef.current;
    const menu = outputMenuRef.current;
    if (!button || !menu) return;

    const rect = button.getBoundingClientRect();
    const menuWidth = menu.offsetWidth || 256;
    const menuHeight = menu.offsetHeight || 208;
    const padding = 8;

    let top = rect.bottom + padding;
    if (top + menuHeight > window.innerHeight - padding) {
      top = Math.max(padding, rect.top - menuHeight - padding);
    }

    let left = rect.right - menuWidth;
    left = Math.min(Math.max(padding, left), window.innerWidth - menuWidth - padding);

    setMenuStyle({
      position: 'fixed',
      top,
      left,
      width: menuWidth,
      zIndex: 100200,
    });
  }, []);

  useLayoutEffect(() => {
    if (!showOutputMenu) return;
    updateMenuPosition();
  }, [showOutputMenu, updateMenuPosition]);

  useEffect(() => {
    if (!showOutputMenu) return;
    const handleReposition = () => updateMenuPosition();
    window.addEventListener('resize', handleReposition);
    window.addEventListener('scroll', handleReposition, true);
    return () => {
      window.removeEventListener('resize', handleReposition);
      window.removeEventListener('scroll', handleReposition, true);
    };
  }, [showOutputMenu, updateMenuPosition]);

  useEffect(() => {
    if (!enableDeviceMenu) return;
    void loadAudioOutputs();
  }, [enableDeviceMenu, loadAudioOutputs]);

  const effectiveDeviceId = selectedAudioOutputDeviceId ?? 'default';
  const selectedDeviceLabel =
    audioOutputs.find(d => d.deviceId === effectiveDeviceId)?.label ??
    t('chat.voiceControls.output.systemDefault');

  const clampedVolume = Math.min(1, Math.max(0, volume));
  const VolumeIcon = clampedVolume <= 0.01 ? VolumeX : Volume2;
  const tooltip = t('chat.voiceControls.output.tooltipWithDevice', {
    percent: Math.round(clampedVolume * 100),
    device: selectedDeviceLabel,
  });

  return (
    <div className={`relative ${className ?? ''}`}>
      <button
        ref={outputButtonRef}
        type="button"
        className="p-1.5 rounded-lg transition-colors flex items-center gap-1 bg-slate-700/50 text-slate-300 hover:bg-sky-500/20 hover:text-sky-200"
        title={tooltip}
        aria-label={tooltip}
        onClick={() => {
          if (enableDeviceMenu) {
            void loadAudioOutputs();
          }
          setShowOutputMenu(prev => !prev);
        }}
      >
        <VolumeIcon size={14} />
        {enableDeviceMenu ? (
          <ChevronDown size={12} className="text-slate-500 hover:text-slate-300" />
        ) : null}
      </button>

      {enableDeviceMenu && showOutputMenu
        ? createPortal(
            <div
              ref={outputMenuRef}
              className="rounded-lg border border-slate-700/70 bg-slate-800/95 shadow-xl py-2 max-h-64 overflow-y-auto"
              style={
                menuStyle
                  ? { ...menuStyle, visibility: 'visible' }
                  : { position: 'fixed', top: 0, left: 0, visibility: 'hidden' }
              }
            >
              <div className="px-3 py-1.5 text-xs font-medium text-slate-400 border-b border-slate-700">
                {t('chat.voiceControls.output.selectSpeakers')}
              </div>
              {showVolumeSlider ? (
                <div className="px-3 py-2 border-b border-slate-700/60">
                  <div className="flex items-center justify-between text-xs text-slate-400 mb-2">
                    <span>{t('chat.voiceControls.output.volume')}</span>
                    <span>{Math.round(clampedVolume * 100)}%</span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={100}
                    step={1}
                    value={Math.round(clampedVolume * 100)}
                    onChange={event => onVolumeChange(Number(event.target.value) / 100)}
                    className="w-full accent-sky-400"
                  />
                </div>
              ) : null}
              {audioOutputs.length === 0 ? (
                <div className="px-3 py-2 text-sm text-slate-500">
                  {t('chat.voiceControls.output.noOutputDevicesFound')}
                </div>
              ) : (
                audioOutputs.map(device => {
                  const isSelected = device.deviceId === effectiveDeviceId;
                  return (
                    <button
                      key={device.deviceId}
                      type="button"
                      onClick={() => {
                        onSelectAudioOutputDevice?.(device.deviceId);
                        setShowOutputMenu(false);
                      }}
                      className={`w-full px-3 py-2 text-left text-sm transition-colors flex items-center gap-2 ${
                        isSelected
                          ? 'bg-green-500/20 text-green-300'
                          : 'text-slate-300 hover:bg-slate-700'
                      }`}
                    >
                      <span
                        className={`w-2 h-2 rounded-full ${isSelected ? 'bg-green-400' : 'bg-transparent'}`}
                      />
                      <span className="truncate flex-1">{device.label}</span>
                    </button>
                  );
                })
              )}
            </div>,
            document.body
          )
        : null}
    </div>
  );
}

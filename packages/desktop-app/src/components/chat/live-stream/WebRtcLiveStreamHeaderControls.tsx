import { useTypedTranslation } from '@/i18n';

import { Keyboard } from 'lucide-react';

import { FUNCTION_KEYS } from './webRtcLiveStreamShared';

type WebRtcLiveStreamHeaderControlsProps = {
  handleFixedKey: (key: string) => void;
  handleReturnKeySubmit: () => void;
  handleTypeSubmit: () => void;
  isInteractive: boolean;
  isPreview: boolean;
  modifierPanelRows: Array<{ key: string; label: string }>;
  pendingModifier: string | null;
  pendingModifierLabel: string | null;
  sendPreviewLabel: string;
  setShowTypePanel: React.Dispatch<React.SetStateAction<boolean>>;
  setTypeInput: React.Dispatch<React.SetStateAction<string>>;
  showTypePanel: boolean;
  typeInput: string;
  typeInputRef: React.MutableRefObject<HTMLInputElement | null>;
};

export function WebRtcLiveStreamHeaderControls({
  handleFixedKey,
  handleReturnKeySubmit,
  handleTypeSubmit,
  isInteractive,
  isPreview,
  modifierPanelRows,
  pendingModifier,
  pendingModifierLabel,
  sendPreviewLabel,
  setShowTypePanel,
  setTypeInput,
  showTypePanel,
  typeInput,
  typeInputRef,
}: WebRtcLiveStreamHeaderControlsProps) {
  const { t } = useTypedTranslation();

  if (isPreview || !isInteractive) {
    return undefined;
  }

  return (
    <div className="relative flex items-center gap-1">
      <button
        onClick={() => {
          setShowTypePanel(value => !value);
        }}
        className="stream-window-icon-button-plain rounded p-1 text-xs font-semibold"
        title={t('liveStream.visualWindow.typeAndKeysTitle')}
      >
        <Keyboard className="h-4 w-4" />
      </button>
      {showTypePanel ? (
        <div className="stream-window-panel absolute right-0 top-8 z-40 w-[24rem] rounded-lg p-2 shadow-2xl">
          <div className="mb-2 grid grid-cols-[repeat(16,minmax(0,1fr))] gap-1">
            <button
              onClick={() => handleFixedKey('escape')}
              className="stream-window-control-button col-span-2 rounded px-2 py-1 text-[9px]"
            >
              Esc
            </button>
            {FUNCTION_KEYS.map(fnKey => (
              <button
                key={fnKey}
                onClick={() => handleFixedKey(fnKey.toLowerCase())}
                className="stream-window-control-button rounded px-1 py-1 text-[9px]"
              >
                {fnKey}
              </button>
            ))}
            <button
              onClick={() => handleFixedKey('delete')}
              className="stream-window-control-button col-span-2 rounded px-2 py-1 text-[9px]"
            >
              Del
            </button>
          </div>
          <div className="flex gap-2">
            {pendingModifierLabel ? (
              <span className="stream-window-panel inline-flex items-center rounded px-2 py-1 text-[11px]">
                {pendingModifierLabel}+
              </span>
            ) : null}
            <input
              ref={typeInputRef}
              value={typeInput}
              onChange={event => setTypeInput(event.target.value)}
              onKeyDown={event => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  handleTypeSubmit();
                }
              }}
              placeholder={
                pendingModifierLabel
                  ? t('liveStream.visualWindow.typeWithModifierPlaceholder', {
                      modifier: pendingModifierLabel,
                    })
                  : t('liveStream.visualWindow.typeTextPlaceholder')
              }
              className="aglit-accent-input flex-1 rounded border bg-slate-950/80 px-2 py-1 text-xs text-slate-100 outline-none"
            />
            <button
              onClick={handleTypeSubmit}
              className="stream-window-control-button rounded px-2 py-1 text-xs"
            >
              {sendPreviewLabel}
            </button>
            <button
              onClick={handleReturnKeySubmit}
              className="stream-window-control-button rounded px-2 py-1 text-xs"
            >
              Return
            </button>
          </div>
          <div className="mt-2 grid grid-cols-5 gap-1">
            {modifierPanelRows.map(item => (
              <button
                key={item.key}
                onClick={() => handleFixedKey(item.key)}
                className={`rounded border px-2 py-1 text-[11px] ${
                  pendingModifier === item.key
                    ? 'stream-window-panel'
                    : 'stream-window-control-button'
                }`}
                title={item.key}
              >
                {item.label}
              </button>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}

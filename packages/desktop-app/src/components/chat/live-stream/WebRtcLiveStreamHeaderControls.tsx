import { useTypedTranslation } from '@/i18n';

import { useEffect, useRef } from 'react';

import { Keyboard, Search, Shield } from 'lucide-react';

import { FUNCTION_KEYS } from './webRtcLiveStreamShared';

type WebRtcLiveStreamHeaderControlsProps = {
  handleFixedKey: (key: string) => void;
  handlePlatformShortcut: (shortcut: 'secure-attention') => void;
  handleReturnKeySubmit: () => void;
  handleSearchShortcut: () => void;
  handleSensitiveTypeSubmit: (submitWithReturn?: boolean) => void;
  handleTypeSubmit: () => void;
  isInteractive: boolean;
  isPreview: boolean;
  modifierPanelRows: Array<{ key: string; label: string }>;
  pendingModifier: string | null;
  pendingModifierLabel: string | null;
  pointerMode: 'touch' | 'trackpad';
  sendPreviewLabel: string;
  sensitiveTypeInput: string;
  setPointerMode: React.Dispatch<React.SetStateAction<'touch' | 'trackpad'>>;
  setShowSensitiveTypePanel: React.Dispatch<React.SetStateAction<boolean>>;
  setSensitiveTypeInput: React.Dispatch<React.SetStateAction<string>>;
  setShowTypePanel: React.Dispatch<React.SetStateAction<boolean>>;
  setTypeInput: React.Dispatch<React.SetStateAction<string>>;
  showSensitiveTypePanel: boolean;
  showTypePanel: boolean;
  typeInput: string;
  typeInputRef: React.MutableRefObject<HTMLInputElement | null>;
};

export function WebRtcLiveStreamHeaderControls({
  handleFixedKey,
  handlePlatformShortcut,
  handleReturnKeySubmit,
  handleSearchShortcut,
  handleSensitiveTypeSubmit,
  handleTypeSubmit,
  isInteractive,
  isPreview,
  modifierPanelRows,
  pendingModifier,
  pendingModifierLabel,
  pointerMode,
  sendPreviewLabel,
  sensitiveTypeInput,
  setPointerMode,
  setShowSensitiveTypePanel,
  setSensitiveTypeInput,
  setShowTypePanel,
  setTypeInput,
  showSensitiveTypePanel,
  showTypePanel,
  typeInput,
  typeInputRef,
}: WebRtcLiveStreamHeaderControlsProps) {
  const { t } = useTypedTranslation();
  const sensitiveTypeInputRef = useRef<HTMLInputElement | null>(null);
  const isWindowsLike = modifierPanelRows.some(item => item.key === 'alt');

  useEffect(() => {
    if (!showTypePanel) {
      return;
    }
    const timer = window.setTimeout(() => {
      typeInputRef.current?.focus();
      typeInputRef.current?.select();
    }, 0);
    return () => {
      window.clearTimeout(timer);
    };
  }, [showTypePanel, typeInputRef]);

  useEffect(() => {
    if (!showSensitiveTypePanel) {
      return;
    }
    const timer = window.setTimeout(() => {
      sensitiveTypeInputRef.current?.focus();
      sensitiveTypeInputRef.current?.select();
    }, 0);
    return () => {
      window.clearTimeout(timer);
    };
  }, [showSensitiveTypePanel]);

  if (isPreview || !isInteractive) {
    return undefined;
  }

  return (
    <div className="relative flex items-center gap-1">
      <button
        onClick={() => setPointerMode(value => (value === 'touch' ? 'trackpad' : 'touch'))}
        className="stream-window-icon-button-plain rounded px-2 py-1 text-[10px] font-semibold"
        title={pointerMode === 'touch' ? 'Switch to trackpad mode' : 'Switch to touch mode'}
      >
        {pointerMode === 'touch' ? 'Touch' : 'Trackpad'}
      </button>
      <button
        onClick={handleSearchShortcut}
        className="stream-window-icon-button-plain rounded p-1 text-xs font-semibold"
        title="Open search"
      >
        <Search className="h-4 w-4" />
      </button>
      <button
        onClick={() => {
          setShowTypePanel(false);
          setShowSensitiveTypePanel(value => !value);
        }}
        className="stream-window-icon-button-plain rounded p-1 text-xs font-semibold"
        title="Type sensitive text"
      >
        <Shield className="h-4 w-4" />
      </button>
      <button
        onClick={() => {
          setShowSensitiveTypePanel(false);
          setShowTypePanel(value => !value);
        }}
        className="stream-window-icon-button-plain rounded p-1 text-xs font-semibold"
        title={t('liveStream.visualWindow.typeAndKeysTitle')}
      >
        <Keyboard className="h-4 w-4" />
      </button>
      {showSensitiveTypePanel ? (
        <div className="stream-window-panel absolute right-0 top-8 z-40 w-[20rem] rounded-lg p-2 shadow-2xl">
          <div className="mb-2 text-[11px] text-slate-300">Type sensitive text</div>
          <div className="flex gap-2">
            <input
              ref={sensitiveTypeInputRef}
              type="password"
              value={sensitiveTypeInput}
              onChange={event => setSensitiveTypeInput(event.target.value)}
              onKeyDown={event => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  handleSensitiveTypeSubmit();
                }
              }}
              placeholder="Sensitive text"
              className="aglit-accent-input flex-1 rounded border bg-slate-950/80 px-2 py-1 text-xs text-slate-100 outline-none"
            />
            <button
              onClick={() => handleSensitiveTypeSubmit()}
              className="stream-window-control-button rounded px-2 py-1 text-xs"
            >
              {t('common.action.send')}
            </button>
            <button
              onClick={() => handleSensitiveTypeSubmit(true)}
              className="stream-window-control-button rounded px-2 py-1 text-xs"
            >
              Send + Return
            </button>
          </div>
          <div className="mt-2 text-[10px] text-slate-400">
            Sensitive text is sent to the remote device but not stored in user action logs.
          </div>
        </div>
      ) : null}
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
          <div className="mt-2 grid grid-cols-4 gap-1">
            {[
              ['tab', 'Tab'],
              ['up', 'Up'],
              ['down', 'Down'],
              ['left', 'Left'],
              ['right', 'Right'],
              ['home', 'Home'],
              ['end', 'End'],
              ['pageup', 'PgUp'],
              ['pagedown', 'PgDn'],
            ].map(([key, label]) => (
              <button
                key={key}
                onClick={() => handleFixedKey(key)}
                className="stream-window-control-button rounded px-2 py-1 text-[11px]"
              >
                {label}
              </button>
            ))}
            {isWindowsLike ? (
              <button
                onClick={() => handlePlatformShortcut('secure-attention')}
                className="stream-window-control-button col-span-2 rounded px-2 py-1 text-[11px]"
              >
                Ctrl+Alt+Del
              </button>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}

import { useTypedTranslation } from '@/i18n';

import { useEffect, useMemo, useRef } from 'react';

import { AppWindow, Clipboard, Hand, History, Keyboard, Mouse, Search, Shield } from 'lucide-react';

import { detectMobileEmbed } from '../../../utils/mobileEmbed';
import { FUNCTION_KEYS } from './webRtcLiveStreamShared';

type WebRtcLiveStreamHeaderControlsProps = {
  handleFixedKey: (key: string) => void;
  handlePlatformShortcut: (shortcut: 'secure-attention') => void;
  handleReturnKeySubmit: () => void;
  handleSearchShortcut: () => void;
  handleSensitiveTypeSubmit: (submitWithReturn?: boolean) => void;
  handleTypeSubmit: () => void;
  framesVisible?: boolean;
  isInteractive: boolean;
  isPreview: boolean;
  modifierPanelRows: Array<{ key: string; label: string }>;
  onOpenAppPicker?: () => void;
  onToggleFramesVisible?: () => void;
  pendingModifier: string | null;
  pendingModifierLabel: string | null;
  panelPlacement?: 'header' | 'dock-left';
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
  framesVisible = false,
  isInteractive,
  isPreview,
  modifierPanelRows,
  onOpenAppPicker,
  onToggleFramesVisible,
  pendingModifier,
  pendingModifierLabel,
  panelPlacement = 'header',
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
  const isTouchLayout = useMemo(() => {
    if (typeof window === 'undefined') {
      return false;
    }
    if (detectMobileEmbed()) {
      return true;
    }
    const coarsePointer = window.matchMedia?.('(pointer: coarse)').matches ?? false;
    const noHover = window.matchMedia?.('(hover: none)').matches ?? false;
    const touchPoints =
      typeof navigator !== 'undefined' && typeof navigator.maxTouchPoints === 'number'
        ? navigator.maxTouchPoints
        : 0;
    return coarsePointer || noHover || touchPoints > 0;
  }, []);
  const panelActionButtonClass = isTouchLayout
    ? 'rounded-md border border-slate-400/45 bg-slate-700/95 px-2.5 py-1.5 text-xs font-semibold text-white shadow-sm hover:bg-slate-600/95'
    : 'stream-window-control-button rounded px-2 py-1 text-xs';
  const typePanelInputClass = `aglit-accent-input flex-1 rounded border bg-slate-950/80 px-2 py-1 text-slate-100 outline-none ${
    isTouchLayout ? 'text-base leading-6' : 'text-xs'
  }`;
  const panelPositionClass =
    panelPlacement === 'dock-left'
      ? 'right-[calc(100%+0.5rem)] top-0'
      : 'right-0 top-11';
  const dockLeftTouchPanelWidthClass = 'w-[min(20rem,calc(100vw-7.25rem))]';
  const sensitiveTypePanelWidthClass =
    panelPlacement === 'dock-left' && isTouchLayout
      ? dockLeftTouchPanelWidthClass
      : isTouchLayout
        ? 'w-[min(24rem,calc(100vw-1.5rem))]'
        : 'w-[20rem]';
  const typePanelWidthClass =
    panelPlacement === 'dock-left' && isTouchLayout
      ? dockLeftTouchPanelWidthClass
      : isTouchLayout
        ? 'w-[min(28rem,calc(100vw-1.5rem))]'
        : 'w-[24rem]';

  useEffect(() => {
    if (!isInteractive) {
      setShowTypePanel(false);
      setShowSensitiveTypePanel(false);
      return;
    }
    return undefined;
  }, [isInteractive, setShowSensitiveTypePanel, setShowTypePanel]);

  useEffect(() => {
    if (!showTypePanel) {
      return;
    }
    const timer = window.setTimeout(() => {
      typeInputRef.current?.focus({ preventScroll: true });
      if (!isTouchLayout) {
        typeInputRef.current?.select();
      }
    }, 0);
    return () => {
      window.clearTimeout(timer);
    };
  }, [isTouchLayout, showTypePanel, typeInputRef]);

  useEffect(() => {
    if (!showSensitiveTypePanel) {
      return;
    }
    const timer = window.setTimeout(() => {
      sensitiveTypeInputRef.current?.focus({ preventScroll: true });
      if (!isTouchLayout) {
        sensitiveTypeInputRef.current?.select();
      }
    }, 0);
    return () => {
      window.clearTimeout(timer);
    };
  }, [isTouchLayout, showSensitiveTypePanel]);

  const canUseAppPicker = Boolean(onOpenAppPicker);

  if (isPreview || (!isInteractive && !onToggleFramesVisible && !canUseAppPicker)) {
    return undefined;
  }

  const handlePasteIntoTypeInput = async (sensitive: boolean) => {
    if (typeof navigator === 'undefined' || !navigator.clipboard?.readText) {
      return;
    }
    try {
      const value = await navigator.clipboard.readText();
      if (!value) {
        return;
      }
      if (sensitive) {
        setSensitiveTypeInput(current => `${current}${value}`);
        setShowSensitiveTypePanel(true);
        setShowTypePanel(false);
      } else {
        setTypeInput(current => `${current}${value}`);
        setShowTypePanel(true);
        setShowSensitiveTypePanel(false);
      }
    } catch {
      // Clipboard access can be denied in embedded webviews; ignore quietly.
    }
  };

  const actionButtonClass =
    'flex min-h-11 w-full min-w-[4.25rem] shrink-0 items-center justify-center rounded-md border-0 bg-transparent px-2 py-2 text-[10px] font-semibold text-white hover:bg-white/10 hover:text-white';
  const interactiveActionButtonClass = `${actionButtonClass} disabled:cursor-not-allowed disabled:opacity-45`;
  const canUseInteractiveActions = isInteractive;

  const renderActionContent = (label: string, icon: React.ReactNode): React.ReactNode => (
    <span className="flex min-w-[3.5rem] flex-col items-center justify-center gap-1 leading-none">
      <span className="text-[10px] font-bold uppercase tracking-[0.04em] text-white">
        {label}
      </span>
      {icon}
    </span>
  );

  return (
    <div className="relative min-w-0 pr-1">
      <div className="flex max-h-[min(20rem,calc(100vh-7rem))] min-w-0 flex-col items-stretch overflow-y-auto scrollbar-none">
        <button
          type="button"
          disabled={!canUseInteractiveActions}
          onClick={() => setPointerMode(value => (value === 'touch' ? 'trackpad' : 'touch'))}
          className={interactiveActionButtonClass}
          title={pointerMode === 'touch' ? 'Switch to trackpad mode' : 'Switch to touch mode'}
          aria-label={pointerMode === 'touch' ? 'Switch to trackpad mode' : 'Switch to touch mode'}
        >
          {pointerMode === 'touch'
            ? renderActionContent('Touch', <Hand className="h-4 w-4" />)
            : renderActionContent('Trackpad', <Mouse className="h-4 w-4" />)}
        </button>
        <button
          type="button"
          disabled={!canUseInteractiveActions || !canUseAppPicker}
          onClick={() => {
            setShowSensitiveTypePanel(false);
            setShowTypePanel(false);
            onOpenAppPicker?.();
          }}
          className={interactiveActionButtonClass}
          title="Select app to control"
          aria-label="Select app to control"
        >
          {renderActionContent('App', <AppWindow className="h-4 w-4" />)}
        </button>
        <button
          type="button"
          disabled={!canUseInteractiveActions}
          onClick={handleSearchShortcut}
          className={interactiveActionButtonClass}
          title="Open search"
          aria-label="Open apps or search"
        >
          {renderActionContent('Search', <Search className="h-4 w-4" />)}
        </button>
        <button
          type="button"
          disabled={!canUseInteractiveActions}
          onClick={() => {
            setShowTypePanel(false);
            setShowSensitiveTypePanel(value => !value);
          }}
          className={interactiveActionButtonClass}
          title="Type sensitive text"
          aria-label="Type password or sensitive text"
        >
          {renderActionContent('Password', <Shield className="h-4 w-4" />)}
        </button>
        <button
          type="button"
          disabled={!canUseInteractiveActions}
          onClick={() => {
            setShowSensitiveTypePanel(false);
            setShowTypePanel(value => !value);
          }}
          className={interactiveActionButtonClass}
          title={t('liveStream.visualWindow.typeAndKeysTitle')}
          aria-label={t('liveStream.visualWindow.typeAndKeysTitle')}
        >
          {renderActionContent('Keyboard', <Keyboard className="h-4 w-4" />)}
        </button>
        {onToggleFramesVisible ? (
          <button
            type="button"
            onClick={onToggleFramesVisible}
            className={actionButtonClass}
            title={
              framesVisible
                ? t('liveStream.windowHeader.hideFrames')
                : t('liveStream.windowHeader.showFrames')
            }
            aria-pressed={framesVisible}
            aria-label={
              framesVisible
                ? t('liveStream.windowHeader.hideFrames')
                : t('liveStream.windowHeader.showFrames')
            }
          >
            {renderActionContent('Audit', <History className="h-4 w-4" />)}
          </button>
        ) : null}
      </div>
      {showSensitiveTypePanel ? (
        <div
          className={`stream-window-panel absolute ${panelPositionClass} z-40 rounded-2xl p-2 shadow-2xl ${
            sensitiveTypePanelWidthClass
          }`}
        >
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
              autoCapitalize="none"
              autoCorrect="off"
              autoComplete="off"
              spellCheck={false}
              inputMode="text"
              enterKeyHint="send"
              className={typePanelInputClass}
            />
            <button
              onClick={() => void handlePasteIntoTypeInput(true)}
              className={panelActionButtonClass}
              title="Paste from clipboard"
            >
              <Clipboard className="h-3.5 w-3.5" />
            </button>
            <button onClick={() => handleSensitiveTypeSubmit()} className={panelActionButtonClass}>
              {t('common.action.send')}
            </button>
            <button
              onClick={() => handleSensitiveTypeSubmit(true)}
              className={panelActionButtonClass}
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
        <div
          className={`stream-window-panel absolute ${panelPositionClass} z-40 rounded-2xl p-2 shadow-2xl ${
            typePanelWidthClass
          }`}
        >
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
              autoCapitalize="none"
              autoCorrect="off"
              autoComplete="off"
              spellCheck={false}
              inputMode="text"
              enterKeyHint="send"
              className={typePanelInputClass}
            />
            <button
              onClick={() => void handlePasteIntoTypeInput(false)}
              className={panelActionButtonClass}
              title="Paste from clipboard"
            >
              <Clipboard className="h-3.5 w-3.5" />
            </button>
            <button onClick={handleTypeSubmit} className={panelActionButtonClass}>
              {sendPreviewLabel}
            </button>
            <button onClick={handleReturnKeySubmit} className={panelActionButtonClass}>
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

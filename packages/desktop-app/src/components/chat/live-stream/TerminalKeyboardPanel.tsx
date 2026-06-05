import { useTypedTranslation } from '@/i18n';

import {
  CSSProperties,
  FormEvent,
  KeyboardEvent,
  SyntheticEvent,
  useCallback,
  useMemo,
  useRef,
  useState,
} from 'react';

import { Keyboard, MessageCircle } from 'lucide-react';

import {
  TERMINAL_FUNCTION_KEYS,
  isMacClient,
  isMobileLikeClient,
  terminalFunctionKeySequence,
  terminalModifierKeyRows,
  toTerminalControlChar,
} from './terminal-stream-keyboard-utils';

type TerminalKeyboardPanelProps = {
  onSendInput: (data: string) => void;
  quickActions?: boolean;
  forceTextInputBridge?: boolean;
  showTextInputBridge?: boolean;
  mobileLayout?: boolean;
  showOpenChatButton?: boolean;
  onOpenChat?: () => void;
  onSetStartDirectory?: () => void;
};

const QUICK_ACTIONS = [
  { id: 'tab', label: 'Auto Complete', secondaryLabel: 'Tab', input: '\t' },
  { id: 'ctrl-c', label: 'Ctrl+C', secondaryLabel: 'Terminate', input: toTerminalControlChar('c') },
  { id: 'enter', label: 'Enter', secondaryLabel: 'Run', input: '\r' },
  { id: 'up', label: '↑', secondaryLabel: 'History', input: '\u001b[A' },
  { id: 'down', label: '↓', secondaryLabel: 'Next', input: '\u001b[B' },
];

const MOBILE_QUICK_ACTION_STYLE = {
  WebkitTouchCallout: 'none',
  WebkitUserSelect: 'none',
  touchAction: 'manipulation',
  userSelect: 'none',
} as CSSProperties;

const REMOTE_TERMINAL_DEBUG_KEY = '__AGLIT_REMOTE_TERMINAL_DEBUG__';

const updateRemoteTerminalDebug = (patch: Record<string, unknown>): void => {
  if (typeof window === 'undefined') {
    return;
  }
  const current = ((window as any)[REMOTE_TERMINAL_DEBUG_KEY] ?? {}) as Record<string, unknown>;
  const next = {
    ...current,
    ...patch,
    updatedAt: Date.now(),
  };
  (window as any)[REMOTE_TERMINAL_DEBUG_KEY] = next;
  try {
    (window as any).ReactNativeWebView?.postMessage?.(
      JSON.stringify({
        type: 'remoteTerminalDebug',
        remoteTerminalDebug: next,
      })
    );
  } catch {
    // Best-effort mobile diagnostics only.
  }
};

export function TerminalKeyboardPanel({
  onSendInput,
  quickActions = false,
  forceTextInputBridge = false,
  showTextInputBridge = true,
  mobileLayout = false,
  showOpenChatButton = false,
  onOpenChat,
  onSetStartDirectory,
}: TerminalKeyboardPanelProps) {
  const { t } = useTypedTranslation();
  const [showTypePanel, setShowTypePanel] = useState(false);
  const [typeInput, setTypeInput] = useState('');
  const [pendingModifier, setPendingModifier] = useState<string | null>(null);
  const mobileInputRef = useRef<HTMLInputElement | null>(null);
  const suppressNextClickRef = useRef(false);
  const lastQuickActionRef = useRef<{ id: string; at: number } | null>(null);

  const handleTerminalPanelKey = useCallback(
    (key: string) => {
      const normalized = key.toLowerCase();
      if (['control', 'command', 'option', 'alt', 'shift', 'fn'].includes(normalized)) {
        setPendingModifier(normalized);
        return;
      }

      const functionSequence = terminalFunctionKeySequence(normalized);
      if (functionSequence) {
        onSendInput(functionSequence);
        setPendingModifier(null);
        return;
      }

      if (normalized === 'escape') {
        onSendInput('\u001b');
        setPendingModifier(null);
      }
    },
    [onSendInput]
  );

  const handleTypeSubmit = useCallback(() => {
    const value = typeInput;
    if (!value) return;
    let next = value;
    if (pendingModifier === 'control') {
      next = value.length === 1 ? toTerminalControlChar(value) : value;
    } else if (pendingModifier === 'option' || pendingModifier === 'alt') {
      next = `\u001b${value}`;
    } else if (pendingModifier === 'shift') {
      next = value.toUpperCase();
    }
    onSendInput(next);
    setTypeInput('');
    setPendingModifier(null);
  }, [onSendInput, pendingModifier, typeInput]);

  const panelKeys = useMemo(() => {
    const platform: 'mac' | 'windows' = isMacClient() ? 'mac' : 'windows';
    return terminalModifierKeyRows(platform);
  }, []);
  const modifierPanelKeys = useMemo(
    () => panelKeys.filter(item => item.key !== 'escape'),
    [panelKeys]
  );
  const pendingModifierLabel = useMemo(() => {
    if (!pendingModifier) return null;
    return panelKeys.find(item => item.key === pendingModifier)?.label ?? pendingModifier;
  }, [panelKeys, pendingModifier]);
  const sendPreviewLabel = useMemo(() => {
    if (!pendingModifierLabel) return t('common.action.send');
    return t('liveStream.terminalWindow.sendWithModifier', {
      modifier: pendingModifierLabel,
      text: typeInput || '...',
    });
  }, [pendingModifierLabel, t, typeInput]);
  const showMobileInputBridge = useMemo(
    () => showTextInputBridge && quickActions && (forceTextInputBridge || isMobileLikeClient()),
    [forceTextInputBridge, quickActions, showTextInputBridge]
  );

  const handleMobileInput = useCallback(
    (event: FormEvent<HTMLInputElement>) => {
      const target = event.currentTarget;
      const nextValue = target.value;
      if (!nextValue) {
        return;
      }
      onSendInput(nextValue);
      target.value = '';
    },
    [onSendInput]
  );

  const handleMobileInputKeyDown = useCallback(
    (event: KeyboardEvent<HTMLInputElement>) => {
      if (event.key === 'Backspace') {
        event.preventDefault();
        onSendInput('\u007f');
        return;
      }
      if (event.key === 'Enter') {
        event.preventDefault();
        onSendInput('\r');
      }
    },
    [onSendInput]
  );

  const handleMobileInputSubmit = useCallback((event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    mobileInputRef.current?.focus();
  }, []);

  const dispatchQuickAction = useCallback(
    (
      action: (typeof QUICK_ACTIONS)[number],
      event?: SyntheticEvent<HTMLElement>,
      source: string = 'direct'
    ) => {
      event?.preventDefault();
      const now = Date.now();
      const lastQuickAction = lastQuickActionRef.current;
      if (mobileLayout && lastQuickAction?.id === action.id && now - lastQuickAction.at < 350) {
        updateRemoteTerminalDebug({
          lastQuickActionDuplicate: {
            id: action.id,
            source,
            at: now,
          },
        });
        return;
      }
      lastQuickActionRef.current = { id: action.id, at: now };
      updateRemoteTerminalDebug({
        lastQuickAction: {
          id: action.id,
          label: `${action.label} ${action.secondaryLabel}`,
          inputLength: action.input.length,
          inputCharCodes: Array.from(action.input).map(char => char.charCodeAt(0)),
          mobileLayout,
          source,
          at: now,
        },
      });
      onSendInput(action.input);
      if (mobileLayout) {
        if (!showMobileInputBridge && document.activeElement instanceof HTMLElement) {
          document.activeElement.blur();
        }
        if (showMobileInputBridge) {
          mobileInputRef.current?.focus();
        }
      }
    },
    [mobileLayout, onSendInput, showMobileInputBridge]
  );

  const handleMobileQuickActionCapture = useCallback(
    (event: SyntheticEvent<HTMLElement>, source: string) => {
      if (!mobileLayout) {
        return;
      }
      const rawTarget = event.target;
      const target = rawTarget instanceof Element ? rawTarget : null;
      const actionElement = target?.closest('[data-terminal-action-id]');
      if (!(actionElement instanceof HTMLElement)) {
        return;
      }
      if (!event.currentTarget.contains(actionElement)) {
        return;
      }
      const actionId = actionElement.getAttribute('data-terminal-action-id');
      const action = QUICK_ACTIONS.find(item => item.id === actionId);
      if (!action) {
        return;
      }
      suppressNextClickRef.current = true;
      dispatchQuickAction(action, event, source);
    },
    [dispatchQuickAction, mobileLayout]
  );

  return (
    <div className="relative flex items-center gap-2">
      {quickActions ? (
        <div
          onPointerDownCapture={event => handleMobileQuickActionCapture(event, 'pointerdown')}
          onTouchEndCapture={event => handleMobileQuickActionCapture(event, 'touchend')}
          onClickCapture={event => handleMobileQuickActionCapture(event, 'click-capture')}
          className={
            mobileLayout
              ? 'flex w-full flex-wrap items-center gap-2 pb-1'
              : 'flex flex-wrap items-center gap-1.5'
          }
        >
          {QUICK_ACTIONS.map(action => (
            <button
              key={action.id}
              type="button"
              data-terminal-action-id={action.id}
              onClick={event => {
                if (suppressNextClickRef.current) {
                  suppressNextClickRef.current = false;
                  event.preventDefault();
                  return;
                }
                dispatchQuickAction(action, event, 'click');
              }}
              onPointerDown={event => {
                if (!mobileLayout) {
                  return;
                }
                suppressNextClickRef.current = true;
                dispatchQuickAction(action, event, 'pointerdown-button');
              }}
              onMouseDown={event => {
                event.preventDefault();
              }}
              style={mobileLayout ? MOBILE_QUICK_ACTION_STYLE : undefined}
              className={
                mobileLayout
                  ? 'inline-flex min-h-11 shrink-0 flex-col items-center justify-center gap-0.5 rounded-xl border border-slate-600/70 bg-slate-900/90 px-3 py-2 text-center text-xs font-semibold leading-tight text-slate-100 transition hover:bg-slate-800 active:bg-slate-700'
                  : 'inline-flex items-center gap-1 rounded-md border border-slate-600/70 bg-slate-900/80 px-2 py-1 text-[10px] font-medium text-slate-100 transition hover:bg-slate-800'
              }
              title={`${action.label} ${action.secondaryLabel}`}
            >
              <span>{action.label}</span>
              <span
                className={
                  mobileLayout ? 'text-[10px] font-medium text-slate-400' : 'text-slate-400'
                }
              >
                {action.secondaryLabel}
              </span>
            </button>
          ))}
          {onSetStartDirectory ? (
            <button
              type="button"
              onClick={event => {
                event.preventDefault();
                onSetStartDirectory();
              }}
              onMouseDown={event => {
                event.preventDefault();
              }}
              style={mobileLayout ? MOBILE_QUICK_ACTION_STYLE : undefined}
              className={
                mobileLayout
                  ? 'inline-flex min-h-11 shrink-0 flex-col items-center justify-center gap-0.5 rounded-xl border border-slate-600/70 bg-slate-900/90 px-3 py-2 text-center text-xs font-semibold leading-tight text-slate-100 transition hover:bg-slate-800 active:bg-slate-700'
                  : 'inline-flex items-center gap-1 rounded-md border border-slate-600/70 bg-slate-900/80 px-2 py-1 text-[10px] font-medium text-slate-100 transition hover:bg-slate-800'
              }
              title="Set Start Directory"
              aria-label="Set Start Directory"
            >
              <span>Set Start</span>
              <span
                className={
                  mobileLayout ? 'text-[10px] font-medium text-slate-400' : 'text-slate-400'
                }
              >
                Directory
              </span>
            </button>
          ) : null}
          {showOpenChatButton ? (
            <button
              type="button"
              onClick={() => {
                if (onOpenChat) {
                  onOpenChat();
                  return;
                }
                window.dispatchEvent(new CustomEvent('aglit:remote-surface-open-chat'));
              }}
              onMouseDown={event => {
                event.preventDefault();
              }}
              style={mobileLayout ? MOBILE_QUICK_ACTION_STYLE : undefined}
              className={
                mobileLayout
                  ? 'inline-flex min-h-11 shrink-0 flex-col items-center justify-center gap-0.5 rounded-xl border border-slate-600/70 bg-slate-900/90 px-3 py-2 text-center text-xs font-semibold leading-tight text-slate-100 transition hover:bg-slate-800 active:bg-slate-700'
                  : 'inline-flex items-center gap-1 rounded-md border border-slate-600/70 bg-slate-900/80 px-2 py-1 text-[10px] font-medium text-slate-100 transition hover:bg-slate-800'
              }
              title="Open chat"
              aria-label="Open chat"
            >
              <MessageCircle className={mobileLayout ? 'h-4 w-4' : 'h-3.5 w-3.5'} />
              <span>Chat</span>
            </button>
          ) : null}
          {showMobileInputBridge ? (
            <form
              onSubmit={handleMobileInputSubmit}
              className={
                mobileLayout
                  ? 'flex min-w-0 basis-full items-center gap-2'
                  : 'flex items-center gap-1.5'
              }
            >
              <input
                ref={mobileInputRef}
                type="text"
                onInput={handleMobileInput}
                onKeyDown={handleMobileInputKeyDown}
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck={false}
                autoFocus={mobileLayout}
                inputMode="text"
                enterKeyHint="send"
                placeholder={mobileLayout ? 'Type to terminal' : undefined}
                className={
                  mobileLayout
                    ? 'min-w-0 flex-1 rounded-xl border border-slate-600/70 bg-slate-950/95 px-3 py-2 text-sm text-slate-100 placeholder:text-slate-500 outline-none focus:border-sky-500'
                    : 'min-w-[7rem] rounded-md border border-slate-600/70 bg-slate-950/90 px-2 py-1 text-[11px] text-slate-100 outline-none focus:border-sky-500'
                }
              />
            </form>
          ) : null}
        </div>
      ) : null}
      {!quickActions ? (
        <button
          type="button"
          onClick={() => setShowTypePanel(value => !value)}
          className="p-1 hover:bg-slate-700 text-slate-300 hover:text-white rounded transition-colors text-xs font-semibold"
          title={t('liveStream.terminalWindow.terminalKeysTitle')}
        >
          <Keyboard className="h-4 w-4" />
        </button>
      ) : null}
      {showTypePanel ? (
        <div className="absolute right-0 top-8 z-40 w-72 rounded-lg border border-slate-700 bg-slate-900/95 p-2 shadow-2xl">
          <div className="mb-2 grid grid-cols-[repeat(13,minmax(0,1fr))] gap-1">
            <button
              onClick={() => handleTerminalPanelKey('escape')}
              className="rounded border border-slate-700 bg-slate-800 px-1 py-1 text-[10px] text-slate-100 hover:bg-slate-700"
            >
              Esc
            </button>
            {TERMINAL_FUNCTION_KEYS.map(fnKey => (
              <button
                key={fnKey}
                onClick={() => handleTerminalPanelKey(fnKey)}
                className="rounded border border-slate-700 bg-slate-800 px-1.5 py-1 text-[10px] text-slate-100 hover:bg-slate-700"
              >
                {fnKey}
              </button>
            ))}
          </div>
          <div className="flex gap-2">
            {pendingModifierLabel ? (
              <span className="inline-flex items-center rounded border border-sky-500/60 bg-sky-600/20 px-2 py-1 text-[11px] text-sky-100">
                {pendingModifierLabel}+
              </span>
            ) : null}
            <input
              value={typeInput}
              onChange={e => setTypeInput(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  handleTypeSubmit();
                }
              }}
              placeholder={
                pendingModifierLabel
                  ? t('liveStream.terminalWindow.typeWithModifierPlaceholder', {
                      modifier: pendingModifierLabel,
                    })
                  : t('liveStream.terminalWindow.typeInputPlaceholder')
              }
              className="flex-1 rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-100 outline-none focus:border-sky-500"
            />
            <button
              onClick={handleTypeSubmit}
              className="rounded border border-slate-700 bg-slate-800 px-2 py-1 text-xs text-slate-100 hover:bg-slate-700"
            >
              {sendPreviewLabel}
            </button>
          </div>
          <div className="mt-2 grid grid-cols-6 gap-1">
            {modifierPanelKeys.map(item => (
              <button
                key={item.key}
                onClick={() => handleTerminalPanelKey(item.key)}
                className={`rounded border px-2 py-1 text-[11px] ${
                  pendingModifier === item.key
                    ? 'border-sky-500 bg-sky-600/20 text-sky-100'
                    : 'border-slate-700 bg-slate-800 text-slate-100 hover:bg-slate-700'
                }`}
                title={item.key}
              >
                {item.label}
              </button>
            ))}
            <button
              onClick={() => onSendInput(toTerminalControlChar('c'))}
              className="rounded border border-slate-700 bg-slate-800 px-2 py-1 text-[11px] text-slate-100 hover:bg-slate-700"
            >
              {t('liveStream.terminalWindow.ctrlC')}
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

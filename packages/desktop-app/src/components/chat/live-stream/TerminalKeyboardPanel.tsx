import { useTypedTranslation } from '@/i18n';

import {
  FormEvent,
  KeyboardEvent,
  MouseEvent,
  TouchEvent,
  useCallback,
  useMemo,
  useRef,
  useState,
} from 'react';

import { Keyboard } from 'lucide-react';

import {
  TERMINAL_FUNCTION_KEYS,
  isMobileLikeClient,
  isMacClient,
  terminalFunctionKeySequence,
  terminalModifierKeyRows,
  toTerminalControlChar,
} from './terminal-stream-keyboard-utils';

type TerminalKeyboardPanelProps = {
  onSendInput: (data: string) => void;
  quickActions?: boolean;
  forceTextInputBridge?: boolean;
  mobileLayout?: boolean;
};

const QUICK_ACTIONS = [
  { id: 'tab', label: 'Tab', secondaryLabel: 'Auto complete', input: '\t' },
  { id: 'ctrl-c', label: 'Ctrl+C', secondaryLabel: 'Terminate', input: toTerminalControlChar('c') },
  { id: 'enter', label: 'Enter', secondaryLabel: 'Run', input: '\r' },
  { id: 'up', label: 'Up', secondaryLabel: 'History', input: '\u001b[A' },
  { id: 'down', label: 'Down', secondaryLabel: 'Next', input: '\u001b[B' },
];

export function TerminalKeyboardPanel({
  onSendInput,
  quickActions = false,
  forceTextInputBridge = false,
  mobileLayout = false,
}: TerminalKeyboardPanelProps) {
  const { t } = useTypedTranslation();
  const [showTypePanel, setShowTypePanel] = useState(false);
  const [typeInput, setTypeInput] = useState('');
  const [pendingModifier, setPendingModifier] = useState<string | null>(null);
  const mobileInputRef = useRef<HTMLInputElement | null>(null);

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
    () => quickActions && (forceTextInputBridge || isMobileLikeClient()),
    [forceTextInputBridge, quickActions]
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

  const handleMobileInputSubmit = useCallback(
    (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      mobileInputRef.current?.focus();
    },
    []
  );

  const dispatchQuickAction = useCallback(
    (input: string) => {
      onSendInput(input);
      if (mobileLayout) {
        mobileInputRef.current?.focus();
      }
    },
    [mobileLayout, onSendInput]
  );

  const handleQuickActionMouseDown = useCallback(
    (event: MouseEvent<HTMLButtonElement>, input: string) => {
      event.preventDefault();
      dispatchQuickAction(input);
    },
    [dispatchQuickAction]
  );

  const handleQuickActionTouchStart = useCallback(
    (event: TouchEvent<HTMLButtonElement>, input: string) => {
      event.preventDefault();
      dispatchQuickAction(input);
    },
    [dispatchQuickAction]
  );

  return (
    <div className="relative flex items-center gap-2">
      {quickActions ? (
        <div
          className={
            mobileLayout
              ? 'flex w-full items-center gap-2 overflow-x-auto pb-1'
              : 'flex flex-wrap items-center gap-1.5'
          }
        >
          {QUICK_ACTIONS.map(action => (
            <button
              key={action.id}
              type="button"
              onClick={() => dispatchQuickAction(action.input)}
              onMouseDown={event => handleQuickActionMouseDown(event, action.input)}
              onTouchStart={event => handleQuickActionTouchStart(event, action.input)}
              className={
                mobileLayout
                  ? 'inline-flex min-h-9 shrink-0 items-center gap-1.5 rounded-xl border border-slate-600/70 bg-slate-900/90 px-3 py-2 text-xs font-medium text-slate-100 transition hover:bg-slate-800'
                  : 'inline-flex items-center gap-1 rounded-md border border-slate-600/70 bg-slate-900/80 px-2 py-1 text-[10px] font-medium text-slate-100 transition hover:bg-slate-800'
              }
              title={`${action.label} ${action.secondaryLabel}`}
            >
              <span>{action.label}</span>
              <span className="text-slate-400">{action.secondaryLabel}</span>
            </button>
          ))}
          {showMobileInputBridge ? (
            <form
              onSubmit={handleMobileInputSubmit}
              className={
                mobileLayout
                  ? 'flex min-w-[12rem] flex-1 items-center gap-2'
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
                className={
                  mobileLayout
                    ? 'min-w-[10rem] flex-1 rounded-xl border border-slate-600/70 bg-slate-950/95 px-3 py-2 text-sm text-slate-100 outline-none focus:border-sky-500'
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

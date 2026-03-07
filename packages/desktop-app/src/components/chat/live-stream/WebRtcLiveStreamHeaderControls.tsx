import { useTypedTranslation } from '@/i18n';

import { AppWindow, Keyboard, Loader2 } from 'lucide-react';

import { FUNCTION_KEYS, type RemoteAppWindowTarget } from './webRtcLiveStreamShared';

type WebRtcLiveStreamHeaderControlsProps = {
  appWindowTargets: RemoteAppWindowTarget[];
  appsError: string | null;
  appsLoading: boolean;
  fetchRemoteApps: () => Promise<void>;
  handleFixedKey: (key: string) => void;
  handleReturnKeySubmit: () => void;
  handleSwitchAppWindow: (target: RemoteAppWindowTarget) => Promise<void>;
  handleSwitchDesktop: () => Promise<void>;
  handleTypeSubmit: () => void;
  isInteractive: boolean;
  isPreview: boolean;
  modifierPanelRows: Array<{ key: string; label: string }>;
  pendingModifier: string | null;
  pendingModifierLabel: string | null;
  remoteAppsCount: number;
  sendPreviewLabel: string;
  setShowAppsPanel: React.Dispatch<React.SetStateAction<boolean>>;
  setShowTypePanel: React.Dispatch<React.SetStateAction<boolean>>;
  setTypeInput: React.Dispatch<React.SetStateAction<string>>;
  showAppsPanel: boolean;
  showTypePanel: boolean;
  switchingStream: boolean;
  typeInput: string;
  typeInputRef: React.MutableRefObject<HTMLInputElement | null>;
};

export function WebRtcLiveStreamHeaderControls({
  appWindowTargets,
  appsError,
  appsLoading,
  fetchRemoteApps,
  handleFixedKey,
  handleReturnKeySubmit,
  handleSwitchAppWindow,
  handleSwitchDesktop,
  handleTypeSubmit,
  isInteractive,
  isPreview,
  modifierPanelRows,
  pendingModifier,
  pendingModifierLabel,
  remoteAppsCount,
  sendPreviewLabel,
  setShowAppsPanel,
  setShowTypePanel,
  setTypeInput,
  showAppsPanel,
  showTypePanel,
  switchingStream,
  typeInput,
  typeInputRef,
}: WebRtcLiveStreamHeaderControlsProps) {
  const { t } = useTypedTranslation();

  if (isPreview || !isInteractive) {
    return undefined;
  }

  return (
    <div className="relative flex items-center gap-1">
      <div className="relative">
        <button
          onClick={() => {
            setShowTypePanel(false);
            setShowAppsPanel(value => {
              const next = !value;
              if (next) {
                void fetchRemoteApps();
              }
              return next;
            });
          }}
          className="p-1 hover:bg-slate-700 text-slate-300 hover:text-white rounded transition-colors text-xs font-semibold"
          title={t('liveStream.visualWindow.switchAppStreamTitle')}
        >
          <AppWindow className="h-4 w-4" />
        </button>
        {showAppsPanel ? (
          <div className="absolute right-0 top-8 z-40 w-80 max-h-80 overflow-auto rounded-lg border border-slate-700 bg-slate-900/95 p-2 shadow-2xl">
            <button
              onClick={() => void handleSwitchDesktop()}
              disabled={switchingStream}
              className="mb-2 flex w-full items-center justify-between rounded border border-slate-700 bg-slate-800 px-2 py-1 text-xs text-slate-100 hover:bg-slate-700 disabled:opacity-60"
            >
              <span>{t('liveStream.visualWindow.desktop')}</span>
              {switchingStream ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
            </button>
            {appsLoading ? (
              <div className="py-3 text-center text-xs text-slate-300">
                {t('liveStream.visualWindow.loadingApps')}
              </div>
            ) : null}
            {appsError ? <div className="py-2 text-xs text-amber-200">{appsError}</div> : null}
            {!appsLoading && remoteAppsCount === 0 && !appsError ? (
              <div className="py-3 text-center text-xs text-slate-400">
                {t('liveStream.visualWindow.noAppWindowsAvailable')}
              </div>
            ) : null}
            <div className="flex flex-col gap-1">
              {appWindowTargets.map(target => (
                <button
                  key={`${target.appId}:${target.windowId || target.windowTitle}`}
                  onClick={() => void handleSwitchAppWindow(target)}
                  disabled={switchingStream}
                  className="flex w-full items-center justify-between rounded border border-slate-700 bg-slate-800 px-2 py-1 text-left text-xs text-slate-100 hover:bg-slate-700 disabled:opacity-60"
                  title={`${target.appName} - ${target.windowTitle}`}
                >
                  <span className="truncate">
                    {target.appName}
                    {target.windowTitle ? ` - ${target.windowTitle}` : ''}
                  </span>
                  {target.isFrontmost ? (
                    <span className="text-[10px] text-emerald-300">
                      {t('liveStream.visualWindow.active')}
                    </span>
                  ) : null}
                </button>
              ))}
            </div>
          </div>
        ) : null}
      </div>
      <button
        onClick={() => {
          setShowAppsPanel(false);
          setShowTypePanel(value => !value);
        }}
        className="p-1 hover:bg-slate-700 text-slate-300 hover:text-white rounded transition-colors text-xs font-semibold"
        title={t('liveStream.visualWindow.typeAndKeysTitle')}
      >
        <Keyboard className="h-4 w-4" />
      </button>
      {showTypePanel ? (
        <div className="absolute right-0 top-8 z-40 w-72 rounded-lg border border-slate-700 bg-slate-900/95 p-2 shadow-2xl">
          <div className="mb-2 grid grid-cols-[repeat(13,minmax(0,1fr))] gap-1">
            <button
              onClick={() => handleFixedKey('escape')}
              className="rounded border border-slate-700 bg-slate-800 px-1 py-1 text-[10px] text-slate-100 hover:bg-slate-700"
            >
              Esc
            </button>
            {FUNCTION_KEYS.map(fnKey => (
              <button
                key={fnKey}
                onClick={() => handleFixedKey(fnKey.toLowerCase())}
                className="rounded border border-slate-700 bg-slate-800 px-0.5 py-1 text-[10px] text-slate-100 hover:bg-slate-700"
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
              className="flex-1 rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-100 outline-none focus:border-sky-500"
            />
            <button
              onClick={handleTypeSubmit}
              className="rounded border border-slate-700 bg-slate-800 px-2 py-1 text-xs text-slate-100 hover:bg-slate-700"
            >
              {sendPreviewLabel}
            </button>
            <button
              onClick={handleReturnKeySubmit}
              className="rounded border border-slate-700 bg-slate-800 px-2 py-1 text-xs text-slate-100 hover:bg-slate-700"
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
                    ? 'border-sky-500 bg-sky-600/20 text-sky-100'
                    : 'border-slate-700 bg-slate-800 text-slate-100 hover:bg-slate-700'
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

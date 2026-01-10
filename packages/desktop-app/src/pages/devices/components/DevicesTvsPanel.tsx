import { useCallback, useEffect, useMemo, useState } from 'react';

import { Clipboard, PlugZap } from 'lucide-react';

import { DetailSectionCard } from '../../../components/DetailSectionCard';
import { ConnectedTvsCard } from './ConnectedTvsCard';

const DEFAULT_TV_DEVICE_KEY = 'aglit_tv_device_id';

const SetupRow = ({ title, steps }: { title: string; steps: string[] }) => (
  <div className="rounded-2xl border border-slate-800/60 bg-slate-950/50 p-4 text-sm text-slate-200">
    <p className="text-sm font-semibold text-slate-100">{title}</p>
    <ul className="mt-2 space-y-1 text-xs text-slate-400">
      {steps.map(step => (
        <li key={step}>{step}</li>
      ))}
    </ul>
  </div>
);

export function DevicesTvsPanel() {
  const [defaultDeviceId, setDefaultDeviceId] = useState('');
  const [saveStatus, setSaveStatus] = useState<'idle' | 'saved'>('idle');

  useEffect(() => {
    try {
      const stored = localStorage.getItem(DEFAULT_TV_DEVICE_KEY);
      if (stored) {
        setDefaultDeviceId(stored);
      }
    } catch {
      // Ignore storage failures.
    }
  }, []);

  const handleSave = useCallback(() => {
    try {
      if (defaultDeviceId.trim().length === 0) {
        localStorage.removeItem(DEFAULT_TV_DEVICE_KEY);
      } else {
        localStorage.setItem(DEFAULT_TV_DEVICE_KEY, defaultDeviceId.trim());
      }
      setSaveStatus('saved');
      setTimeout(() => setSaveStatus('idle'), 1500);
    } catch {
      setSaveStatus('idle');
    }
  }, [defaultDeviceId]);

  const handleCopyEnv = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(`AGLIT_TV_DEVICE=${defaultDeviceId.trim()}`);
      setSaveStatus('saved');
      setTimeout(() => setSaveStatus('idle'), 1500);
    } catch {
      // Ignore clipboard failures.
    }
  }, [defaultDeviceId]);

  const saveLabel = useMemo(() => {
    if (saveStatus === 'saved') {
      return 'Saved';
    }
    return 'Save';
  }, [saveStatus]);

  return (
    <div className="space-y-6">
      <DetailSectionCard
        title="TV setup"
        description="Enable the right control mode for each platform before automation."
        headerRight={
          <div className="inline-flex items-center gap-2 text-xs text-slate-400">
            <PlugZap className="h-3.5 w-3.5" />
            <span>Required for discovery + control</span>
          </div>
        }
      >
        <div className="grid gap-3 lg:grid-cols-2">
          <SetupRow
            title="Android TV (ADB)"
            steps={[
              'Settings → Device Preferences → About → tap Build 7x',
              'Developer options → Wireless debugging → Pair device',
              'Use the pairing code with action=pair, then action=connect',
            ]}
          />
          <SetupRow
            title="Roku (ECP)"
            steps={[
              'Settings → System → Advanced system settings',
              'Control by mobile apps → Permissive',
              'Ensure Roku and desktop are on the same network',
            ]}
          />
        </div>
      </DetailSectionCard>

      <DetailSectionCard
        title="Preferred TV"
        description="Store a default TV id for quick copy/paste into tools."
      >
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
          <input
            type="text"
            value={defaultDeviceId}
            onChange={event => setDefaultDeviceId(event.target.value)}
            placeholder="roku:192.168.1.5:8060 or 192.168.1.12:5555"
            className="flex-1 rounded-xl border border-slate-700/60 bg-slate-950/80 px-4 py-2 text-sm text-slate-100 placeholder-slate-500 focus:border-sky-400/60 focus:outline-none"
          />
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleSave}
              className="rounded-xl border border-slate-700/60 px-3 py-2 text-xs font-semibold text-slate-100 transition hover:border-slate-500/80 hover:text-white"
            >
              {saveLabel}
            </button>
            <button
              type="button"
              onClick={handleCopyEnv}
              disabled={!defaultDeviceId.trim()}
              className="inline-flex items-center gap-2 rounded-xl border border-slate-700/60 px-3 py-2 text-xs font-semibold text-slate-100 transition hover:border-slate-500/80 hover:text-white disabled:cursor-not-allowed disabled:opacity-60"
            >
              <Clipboard className="h-3.5 w-3.5" />
              Copy env
            </button>
          </div>
        </div>
        <p className="mt-2 text-xs text-slate-500">
          Use this value as the default `deviceId` when invoking TV tools.
        </p>
      </DetailSectionCard>

      <ConnectedTvsCard />
    </div>
  );
}

import { normalizeStorybookDefaults } from './normalizeStorybookDefaults';
import type { P1AvatarInput } from '@aglit-ai/types';
import { useCallback, useEffect, useRef, useState } from 'react';
import { executeTool } from '../../../hooks/useToolsAPI';
import { useDeviceChanges } from '../../../hooks/useDeviceChanges';
import { DEFAULT_STORYBOOK, type StorybookSettings } from './avatarPresentation';
export type StorybookArguments = Record<string, unknown> & { action: P1AvatarInput['action'] };
export type StorybookScope = { employeeId: string; sessionId: string; deviceId?: string | null };
export type StorybookResult = { success: boolean; state: StorybookSettings; configured?: boolean; error?: string; url?: string; format?: 'image' | 'gif' | 'vrm'; downloadUrl?: string };
export function useStorybook(scope: StorybookScope | null, enabled: boolean, defaults: StorybookSettings = DEFAULT_STORYBOOK) {
  const scopeKey = JSON.stringify([scope?.employeeId, scope?.sessionId, scope?.deviceId]);
  const activeScope = useRef(scopeKey); activeScope.current = scopeKey;
  const stateScope = useRef(scopeKey);
  const [settings, setSettings] = useState<StorybookSettings>(defaults);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const generation = useRef(0);
  const revision = useRef(0);
  const mutating = useRef(false);
  const defaultSettings = useRef(defaults); defaultSettings.current = defaults;
  const latest = useRef(settings); latest.current = settings;
  const run = useCallback(async (args: StorybookArguments): Promise<StorybookResult> => {
    if (!scope) throw Error('Open a chat before changing its avatar.');
    const owned = generation.current;
    const mutation = args.action !== 'get';
    if (mutating.current) {
      if (!mutation) return { success: true, state: latest.current };
      throw Error('Wait for the current avatar change to finish.');
    }
    if (mutation) { revision.current++; mutating.current = true; setBusy(true); }
    const startedRevision = revision.current;
    try {
      const response = await executeTool({ toolName: 'p1_avatar', args: args as P1AvatarInput, employeeId: scope.employeeId, sessionId: scope.sessionId, deviceId: scope.deviceId ?? undefined, userHidden: true, persistExecution: args.action !== 'get', x_aglit_ai_tool_reason: args.action === 'set_enabled' ? (args.enabled ? 'Enabled storybook mode' : 'Disabled storybook mode') : ({ get: 'Read avatar settings', set_avatar: 'Changed avatar', set_background: 'Changed background', set_voice: 'Changed voice', create_action: 'Created avatar action', play_action: 'Played avatar action', import_asset: 'Imported avatar asset', download_asset: 'Downloaded avatar asset', export: 'Exported avatar settings' }[args.action] ?? 'Updated avatar settings') });
      if (!response.success) throw Error(response.error ?? 'The storybook tool is unavailable in this runtime.');
      let data = response.data as StorybookResult | undefined;
      if (!data?.state) {
        for (const block of (response.raw as { content?: { type: string; text?: string }[] } | undefined)?.content ?? []) if (block.type === 'text' && block.text) { try { const parsed = JSON.parse(block.text); if (parsed.state || parsed.error) data = parsed; } catch {} }
      }
      if (!data?.success || !data.state) throw Error(data?.error ?? 'The storybook tool is unavailable in this runtime.');
      data = { ...data, state: normalizeStorybookDefaults(data.state, data.configured, defaultSettings.current) };
      if (activeScope.current === scopeKey && owned === generation.current && startedRevision === revision.current) { latest.current = data.state; setSettings(data.state); setError(null); }
      return data;
    } catch (failure) { if (activeScope.current === scopeKey && owned === generation.current) setError(failure instanceof Error ? failure.message : 'Unable to update avatar.'); throw failure; }
    finally { if (mutation && owned === generation.current) { mutating.current = false; setBusy(false); } }
  }, [scope?.employeeId, scope?.sessionId, scope?.deviceId]);
  useEffect(() => { generation.current++; revision.current++; stateScope.current = scopeKey; mutating.current = false; latest.current = defaultSettings.current; setSettings(defaultSettings.current); setError(null); setBusy(false); return () => { generation.current++; }; }, [scope?.employeeId, scope?.sessionId, scope?.deviceId]);
  const readStorybook = useRef<() => void>(() => undefined);
  useEffect(() => {
    if (!enabled || !scope) { readStorybook.current = () => undefined; return; }
    let disposed = false, reading = false, again = false;
    const read = async () => {
      if (disposed || document.visibilityState === 'hidden') return;
      if (reading) { again = true; return; }
      reading = true;
      try { await run({ action: 'get' }); } catch {} finally { reading = false; }
      if (again && !disposed) { again = false; void read(); }
    };
    readStorybook.current = () => void read();
    void read();
    return () => { disposed = true; readStorybook.current = () => undefined; };
  }, [run, enabled]);
  // The device announces every avatar change (including played expressions) at once.
  useDeviceChanges('storybook', () => readStorybook.current(), { enabled: Boolean(enabled && scope), deviceId: scope?.deviceId ?? null });
  const current = stateScope.current === scopeKey;
  return { settings: current ? settings : defaults, run, busy: current && busy, error: current ? error : null };
}

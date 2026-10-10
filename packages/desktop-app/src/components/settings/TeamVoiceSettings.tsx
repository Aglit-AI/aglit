import { useCallback, useEffect, useRef, useState } from 'react';

import {
  OPENAI_CODEX_REALTIME_VOICES,
  type OpenAiCodexRealtimeVoice,
} from '@aglit-ai/types';

import { createDesktopPublicApiClient } from '../../lib/publicApiClient';

const client = createDesktopPublicApiClient();
type Preference = { realtimeVoice: OpenAiCodexRealtimeVoice | null; canManage: boolean };
const errorText = (error: unknown) =>
  error instanceof Error ? error.message : 'Unable to update team voice';

export function parseTeamVoiceDraft(value: string): OpenAiCodexRealtimeVoice | null {
  if (value === '') return null;
  const voice = OPENAI_CODEX_REALTIME_VOICES.find(voice => voice === value);
  if (!voice) throw new Error('Choose a supported team voice.');
  return voice;
}

/** Mount with a teamId key so team changes discard drafts and pending UI results. */
export function TeamVoiceSettings({ teamId }: { teamId: string }) {
  const [preference, setPreference] = useState<Preference | null>(null);
  const [draft, setDraft] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const controller = useRef<AbortController | null>(null);
  const load = useCallback(async () => {
    controller.current?.abort();
    const request = new AbortController();
    controller.current = request;
    setLoading(true);
    setPreference(null);
    setDraft('');
    setError(null);
    setSaved(false);
    try {
      const value = await client.invoke('/companies/teams/:teamId/voice-preference',
        { teamId, action: 'read' }, { signal: request.signal });
      if (request.signal.aborted) return;
      setPreference(value);
      setDraft(value.realtimeVoice ?? '');
    } catch (failure) {
      if (!request.signal.aborted) setError(errorText(failure));
    } finally {
      if (!request.signal.aborted) setLoading(false);
    }
  }, [teamId]);
  useEffect(() => {
    void load();
    return () => controller.current?.abort();
  }, [load]);
  const save = async () => {
    if (!preference?.canManage || busy || loading) return;
    const request = new AbortController();
    controller.current?.abort();
    controller.current = request;
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      const realtimeVoice = parseTeamVoiceDraft(draft);
      const value = await client.invoke('/companies/teams/:teamId/voice-preference',
        { teamId, action: 'write', realtimeVoice }, { signal: request.signal });
      if (request.signal.aborted) return;
      setPreference(value);
      setDraft(value.realtimeVoice ?? '');
      setSaved(true);
    } catch (failure) {
      if (!request.signal.aborted) setError(errorText(failure));
    } finally {
      if (!request.signal.aborted) setBusy(false);
    }
  };
  const validDraft = draft === '' || OPENAI_CODEX_REALTIME_VOICES.some(voice => voice === draft);
  return (
    <section aria-label="Team voice" className="space-y-3 rounded-xl border border-neutral-200 p-3">
      <div>
        <h3 className="font-semibold text-neutral-950">Team voice</h3>
        <p className="mt-1 text-neutral-500">Save a named voice default for this team.</p>
      </div>
      {loading && <p role="status" className="text-neutral-500">Loading team voice…</p>}
      {error && <p role="alert" className="break-words text-amber-800">{error}</p>}
      {!loading && !preference && (
        <button type="button" className="font-medium underline underline-offset-4" onClick={() => void load()}>Retry team voice</button>
      )}
      {!loading && preference && (
        <>
          <label className="flex min-w-0 flex-col gap-1.5">
            <span className="font-medium">Default voice</span>
            <select aria-label="Team default voice" value={draft}
              disabled={!preference.canManage || busy}
              onChange={event => { setDraft(event.target.value); setSaved(false); }}
              className="block w-full min-w-0 rounded-xl border border-neutral-200 bg-white px-3 py-2.5 text-xs text-neutral-900 focus:outline-none focus:ring-2 focus:ring-neutral-100 disabled:opacity-50">
              <option value="">No team override</option>
              {!validDraft && <option value={draft} disabled>Unavailable voice: {draft}</option>}
              {OPENAI_CODEX_REALTIME_VOICES.map(voice => (
                <option key={voice} value={voice}>{voice === 'sol' ? 'Sol (neutral)' : voice.charAt(0).toUpperCase() + voice.slice(1)}</option>
              ))}
            </select>
          </label>
          {!preference.canManage && <p className="text-neutral-500">A team administrator can change this default.</p>}
          {preference.canManage && (
            <button type="button" onClick={() => void save()}
              disabled={busy || !validDraft || draft === (preference.realtimeVoice ?? '')}
              className="inline-flex w-full items-center justify-center rounded-xl bg-neutral-950 px-4 py-2.5 text-xs font-medium text-white hover:bg-neutral-800 disabled:cursor-not-allowed disabled:opacity-40">
              {busy ? 'Saving…' : 'Save team voice'}
            </button>
          )}
          {saved && <p role="status" className="text-neutral-600">Team voice preference saved.</p>}
        </>
      )}
    </section>
  );
}

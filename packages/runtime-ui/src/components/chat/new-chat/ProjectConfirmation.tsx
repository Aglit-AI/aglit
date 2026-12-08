import { useEffect, useId, useState, useSyncExternalStore } from 'react';

/**
 * A synced project whose source computer must confirm this computer again (for example
 * after a sign-out revoked the pairing). The source shows a security code; the person
 * types it here and the project opens with no chat or CLI step.
 */
export type ProjectConfirmation = { key: string; projectName: string; submit(code: string): Promise<void> };

const CHALLENGE = /challenge_id ([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})/i;
let current: ProjectConfirmation | null = null;
const listeners = new Set<() => void>();
const notify = () => { for (const listener of listeners) listener(); };

/** The challenge ID in a project-open error, when the source asked for its security code. */
export function projectConfirmationChallenge(error: unknown): string | undefined {
  return error instanceof Error ? CHALLENGE.exec(error.message)?.[1] : undefined;
}
export function setProjectConfirmation(next: ProjectConfirmation | null) {
  if (current === next) return;
  current = next;
  notify();
}
export function clearProjectConfirmation(key?: string) {
  if (current && (key === undefined || current.key === key)) setProjectConfirmation(null);
}
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export function useProjectConfirmation() {
  return useSyncExternalStore(subscribe, () => current, () => null);
}

/** Code entry for the pending project confirmation; renders nothing when none is pending. */
export function ProjectConfirmationPrompt({ className = '' }: { className?: string }) {
  const confirmation = useProjectConfirmation();
  const inputId = useId();
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { setCode(''); setError(''); setBusy(false); }, [confirmation?.key]);
  if (!confirmation) return null;
  const valid = /^[0-9]{4,12}$/.test(code);
  const submit = async () => {
    if (!valid || busy) return;
    setBusy(true); setError('');
    try {
      await confirmation.submit(code);
      clearProjectConfirmation(confirmation.key);
    } catch (failure) {
      setError(failure instanceof Error && !projectConfirmationChallenge(failure) ? failure.message
        : 'That code didn’t work. Check the newest code on the source computer and try again.');
      setBusy(false);
    }
  };
  return <form className={`space-y-2 rounded-lg border border-[var(--aglit-color-border)] p-3 ${className}`}
    onSubmit={event => { event.preventDefault(); void submit(); }}>
    <label htmlFor={inputId} className="block text-sm font-medium">Confirm this computer for {confirmation.projectName}</label>
    <p className="text-xs text-[var(--aglit-color-secondary)]">
      The project’s source computer shows a security code. Enter it here. On that computer you can also run <code>aglit access codes</code> to see it.
    </p>
    <div className="flex gap-2">
      <input id={inputId} value={code} disabled={busy} autoFocus inputMode="numeric" autoComplete="one-time-code" maxLength={12}
        placeholder="Security code" aria-invalid={!!error}
        onChange={event => { setCode(event.target.value.replace(/\D/g, '')); setError(''); }}
        className="min-h-11 min-w-0 flex-1 rounded-lg border border-[var(--aglit-color-border)] bg-[var(--aglit-color-surface)] px-3 text-base tracking-widest text-[var(--aglit-color-text)] focus:outline-none focus:ring-2 focus:ring-neutral-400" />
      <button type="submit" disabled={!valid || busy}
        className="min-h-11 rounded-lg border border-[var(--aglit-color-border)] bg-[var(--aglit-color-raised)] px-3 text-sm text-[var(--aglit-color-text)] disabled:opacity-50 focus-visible:ring-2 focus-visible:ring-neutral-500">
        {busy ? 'Confirming…' : 'Confirm'}
      </button>
    </div>
    {error && <p role="alert" className="text-xs text-[var(--aglit-color-danger)]">{error}</p>}
  </form>;
}

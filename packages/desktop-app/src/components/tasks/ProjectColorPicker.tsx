import { useEffect, useId, useState } from 'react';

import { FolderKanban } from 'lucide-react';

const normalizeColor = (color?: string) =>
  /^#[0-9a-f]{6}$/i.test(color ?? '') ? color!.toLowerCase() : '#6366f1';

export function ProjectColorPicker({
  projectId,
  projectName,
  color,
  disabled = false,
  onSave,
}: {
  projectId: string;
  projectName: string;
  color?: string;
  disabled?: boolean;
  onSave: (projectId: string, color: string) => Promise<unknown>;
}) {
  const persistedColor = normalizeColor(color);
  const [draft, setDraft] = useState(persistedColor);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const validationId = useId();
  const validDraft = /^#[0-9a-f]{6}$/i.test(draft);
  const unchanged = draft.toLowerCase() === persistedColor;
  useEffect(() => {
    setDraft(persistedColor);
    setError('');
  }, [projectId, persistedColor]);

  return (
    <form
      className="flex flex-wrap items-center gap-2 rounded-lg border border-neutral-200 bg-white px-2 py-1 text-xs text-neutral-700"
      aria-label={`Project color: ${projectName}`}
      onSubmit={event => {
        event.preventDefault();
        if (disabled || saving || !validDraft || unchanged) return;
        setSaving(true);
        setError('');
        void onSave(projectId, draft.toLowerCase())
          .catch(reason => {
            setError(
              reason instanceof Error ? reason.message : 'Project color could not be saved.'
            );
          })
          .finally(() => setSaving(false));
      }}
    >
      <FolderKanban
        className="h-3.5 w-3.5 shrink-0"
        style={{ color: persistedColor }}
        aria-hidden="true"
      />
      <label className="flex items-center gap-2">
        Project color
        <input
          type="color"
          value={validDraft ? draft.toLowerCase() : persistedColor}
          disabled={disabled || saving}
          onChange={event => setDraft(event.target.value)}
          className="h-6 w-7 cursor-pointer rounded border border-neutral-200 bg-white p-0.5 disabled:cursor-not-allowed"
        />
      </label>
      <label className="flex items-center gap-2">
        Hex
        <input
          type="text"
          aria-label="Project color hex"
          aria-invalid={!validDraft}
          aria-describedby={!validDraft ? validationId : undefined}
          value={draft}
          disabled={disabled || saving}
          maxLength={7}
          autoComplete="off"
          spellCheck={false}
          onChange={event => setDraft(event.target.value)}
          className="w-20 rounded border border-neutral-200 bg-white px-1.5 py-1 font-mono disabled:opacity-50"
        />
      </label>
      <button
        type="submit"
        disabled={disabled || saving || !validDraft || unchanged}
        className="rounded px-2 py-1 font-medium hover:bg-neutral-50 disabled:opacity-50"
      >
        {saving ? 'Saving…' : 'Save color'}
      </button>
      {!validDraft ? (
        <span id={validationId} className="text-red-700">
          Use # followed by six hex digits.
        </span>
      ) : null}
      {error ? (
        <span role="alert" className="max-w-64 text-red-700">
          {error}
        </span>
      ) : null}
    </form>
  );
}

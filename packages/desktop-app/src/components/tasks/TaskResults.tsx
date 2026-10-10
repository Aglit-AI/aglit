import React from 'react';

import { type TaskCompletionArtifact, parseTaskCompletionArtifacts } from '@aglit-ai/types';

export function readTaskResults(value: unknown): TaskCompletionArtifact[] {
  try {
    return parseTaskCompletionArtifacts(value ?? []);
  } catch {
    return [];
  }
}

export function TaskResults({ artifacts }: { artifacts: TaskCompletionArtifact[] }) {
  const [previews, setPreviews] = React.useState<Set<string>>(new Set());
  if (!artifacts.length) return null;
  return (
    <section aria-label="Results" className="rounded-lg border border-neutral-200 bg-white p-4">
      <h3 className="mb-2 text-sm font-semibold text-neutral-900">Results</h3>
      <ul className="space-y-2">
        {artifacts.map((artifact, index) => (
          <li key={`${artifact.url}:${index}`} className="min-w-0">
            <a
              href={artifact.url}
              target="_blank"
              rel="noopener noreferrer"
              referrerPolicy="no-referrer"
              className="break-words text-sm font-medium text-blue-700 underline underline-offset-2"
            >
              {artifact.title}
            </a>
            {artifact.kind === 'image' &&
              (previews.has(artifact.url) ? (
                <a
                  href={artifact.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  referrerPolicy="no-referrer"
                >
                  <img
                    src={artifact.url}
                    alt={artifact.title}
                    referrerPolicy="no-referrer"
                    crossOrigin="anonymous"
                    className="mt-2 max-h-32 max-w-full rounded-md border border-neutral-200 object-contain"
                  />
                </a>
              ) : (
                <button
                  type="button"
                  className="ml-2 text-xs text-neutral-600 underline"
                  onClick={() => setPreviews(current => new Set([...current, artifact.url]))}
                >
                  Show image preview
                </button>
              ))}
          </li>
        ))}
      </ul>
    </section>
  );
}

export function TaskResultsEditor({
  artifacts,
  onChange,
  disabled,
}: {
  artifacts: TaskCompletionArtifact[];
  onChange: (artifacts: TaskCompletionArtifact[]) => void;
  disabled: boolean;
}) {
  const update = (index: number, changes: Partial<TaskCompletionArtifact>) =>
    onChange(
      artifacts.map((artifact, i) => (i === index ? { ...artifact, ...changes } : artifact))
    );
  const fieldClass =
    'w-full min-w-0 rounded-lg border border-neutral-200 bg-white px-3 py-2 text-sm text-neutral-900';
  return (
    <fieldset disabled={disabled} className="rounded-lg border border-neutral-200 bg-white p-4">
      <legend className="px-1 text-sm font-semibold text-neutral-900">
        Result links (optional)
      </legend>
      <div className="space-y-3">
        {artifacts.map((artifact, index) => (
          <div key={index} className="grid min-w-0 gap-2 sm:grid-cols-2">
            <input
              aria-label={`Result ${index + 1} title`}
              placeholder="Title"
              maxLength={120}
              value={artifact.title}
              onChange={event => update(index, { title: event.target.value })}
              className={fieldClass}
            />
            <input
              aria-label={`Result ${index + 1} URL`}
              placeholder="https://"
              type="url"
              maxLength={2048}
              value={artifact.url}
              onChange={event => update(index, { url: event.target.value })}
              className={fieldClass}
            />
            <select
              aria-label={`Result ${index + 1} type`}
              value={artifact.kind}
              className={fieldClass}
              onChange={event =>
                update(index, { kind: event.target.value as TaskCompletionArtifact['kind'] })
              }
            >
              <option value="link">Link</option>
              <option value="image">Image</option>
            </select>
            <button
              type="button"
              aria-label={`Remove result ${index + 1}`}
              className="text-left text-sm text-neutral-600 underline"
              onClick={() => onChange(artifacts.filter((_, i) => i !== index))}
            >
              Remove
            </button>
          </div>
        ))}
        <button
          type="button"
          disabled={artifacts.length >= 10}
          className="text-sm font-medium text-blue-700 disabled:opacity-50"
          onClick={() => onChange([...artifacts, { title: '', url: '', kind: 'link' }])}
        >
          Add result link
        </button>
      </div>
    </fieldset>
  );
}

import { useEffect, useState } from 'react';
import { RuntimeApiEndpoint, type RuntimeApi } from '@aglit-ai/types';
import { CodexMemoryDocumentEditor } from './CodexMemoryDocumentEditor';
import { getRuntimeAPI } from '../../api/runtime-api';

export function CodexMemorySettings({ agentId }: { agentId: string }) {
  const [view, setView] = useState<RuntimeApi.GetAgentCodexMemoriesOutput>();
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setView(undefined); setError('');
    void getRuntimeAPI().requestEndpoint(RuntimeApiEndpoint.GET_AGENT_CODEX_MEMORIES, {
      input: { agentId }, cache: 'no-store', signal: AbortSignal.any([controller.signal, AbortSignal.timeout(12000)]),
    }).then(value => { if (!controller.signal.aborted) setView(value); })
      .catch(() => { if (!controller.signal.aborted) setError('Couldn’t load Codex memories.'); });
    return () => controller.abort();
  }, [agentId, attempt]);
  return <div className="space-y-4">
    <div className="flex items-center justify-between gap-3">
      <h3 className="text-sm font-semibold text-neutral-950">Codex memories</h3>
      <button type="button" className="text-xs underline" onClick={() => setAttempt(value => value + 1)}>Refresh</button>
    </div>
    <p className="text-xs text-neutral-500">Memories saved by Codex on this computer. Edits are checked against the latest saved contents.</p>
    {!view && !error && <p role="status" className="text-sm text-neutral-500">Loading Codex memories…</p>}
    {error && <p role="alert" className="text-sm text-red-700">{error} <button type="button" className="underline" onClick={() => setAttempt(value => value + 1)}>Try again</button></p>}
    {view?.status === 'empty' && <p role="status" className="text-sm text-neutral-500">Codex hasn’t saved any memories on this computer yet.</p>}
    {view?.status === 'unavailable' && <p role="status" className="text-sm text-neutral-500">This app version doesn’t support viewing native Codex memories yet.</p>}
    {view?.status === 'unsupported' && <p role="status" className="text-sm text-neutral-500">Codex memories are available when this computer uses Codex.</p>}
    {view?.documents.map(document => <section key={document.name} className="space-y-2 rounded-xl border border-neutral-200 p-4">
      <CodexMemoryDocumentEditor key={document.name} agentId={agentId} name={document.name} text={document.text} onSaved={() => setAttempt(value => value + 1)} />
    </section>)}
  </div>;
}

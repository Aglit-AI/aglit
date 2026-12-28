import { draftKey, loadDraft, rememberDraft } from './editorRecoveryDraft';
import { readVersion, reconcileText, saveVersion, type TextVersion } from './reconciledText';
import { p1_fileTools } from '@/generated/tool-client';
import { ArrowLeft, FileCode2, FolderSearch, Loader2, MessageCircle, Save } from 'lucide-react';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';

type RemoteFileEditorPageProps = {
  employeeId?: string | null;
  sessionId?: string | null;
  onBack?: () => void;
  onOpenChat?: () => void;
  chatOpen?: boolean;
};

type FileSearchResult = {
  path: string;
};

const extractSearchResults = (value: unknown): FileSearchResult[] => {
  if (!value || typeof value !== 'object') {
    return [];
  }
  const record = value as Record<string, unknown>;
  const candidates = [record.files, record.paths, record.matches, record.results];
  for (const candidate of candidates) {
    if (!Array.isArray(candidate)) {
      continue;
    }
    return candidate
      .map(item => {
        if (typeof item === 'string') {
          return { path: item };
        }
        if (item && typeof item === 'object') {
          const itemRecord = item as Record<string, unknown>;
          const path = itemRecord.path ?? itemRecord.file_path ?? itemRecord.filePath;
          if (typeof path === 'string') {
            return { path };
          }
        }
        return null;
      })
      .filter((item): item is FileSearchResult => Boolean(item?.path));
  }
  const text = typeof record.matches === 'string' ? record.matches : '';
  if (!text) {
    return [];
  }
  return text
    .split('\n')
    .map(path => path.trim())
    .filter(Boolean)
    .map(path => ({ path }));
};

export function RemoteFileEditorPage(props: RemoteFileEditorPageProps) {
  return <ScopedFileEditor key={JSON.stringify([props.employeeId, props.sessionId])} {...props} />;
}

const ScopedFileEditor = memo(function ScopedFileEditor({
  employeeId,
  sessionId,
  onBack,
  onOpenChat,
  chatOpen = false,
}: RemoteFileEditorPageProps) {
  const [rootPath, setRootPath] = useState('');
  const [filePattern, setFilePattern] = useState('*');
  const [filePath, setFilePath] = useState('');
  const [content, setContent] = useState('');
  const [results, setResults] = useState<FileSearchResult[]>([]);
  const [status, setStatus] = useState('Open a file path or search for files.');
  const [error, setError] = useState<string | null>(null);
  const [loadingAction, setLoadingAction] = useState<'search' | 'open' | 'save' | null>(null);

  const toolOptions = useMemo(
    () => ({
      employeeId: employeeId ?? undefined,
      sessionId: sessionId ?? undefined,
      source: 'user',
      userInitiated: true,
    }),
    [employeeId, sessionId,]
  );
  const [base, setBase] = useState<TextVersion | null>(null);
  const [review, setReview] = useState<{ shared: TextVersion; mine: string } | null>(null);
  const [pending, setPending] = useState(false);
  const busy = useRef(false);
  const submitted = useRef<{ path: string; draft: string; merged: string } | null>(null);
  const hasUnsavedChanges = !!base && (content !== base.text || !!review);
  const [remember, setRemember] = useState(false);
  const key = draftKey(employeeId, sessionId, base?.path ?? '');
  useEffect(() => {
    if (!remember || !key || !base) return;
    const persist = () => {
      if (!rememberDraft(key, hasUnsavedChanges ? { base, text: content, savedAt: Date.now() } : null)) {
        setRemember(false);
        setError('Tab storage unavailable. Download the draft before leaving.');
      }
    };
    const timer = window.setTimeout(persist, 250);
    window.addEventListener('pagehide', persist);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('pagehide', persist);
    };
  }, [remember, key, base, content, hasUnsavedChanges]);

  const accept = (version: TextVersion) => {
    if (remember && key && !rememberDraft(key, null)) setError('Could not clear the previous tab draft.');
    setRemember(false);
    submitted.current = null;
    setBase(version);
    setFilePath(version.path);
    setContent(version.text);
    setReview(null);
    setPending(false);
  };

  const openFile = async (path = filePath) => {
    if (busy.current || loadingAction) return;
    if (hasUnsavedChanges) {
      setError('Save or download and discard the current draft before opening another file.');
      return;
    }
    if (!path.trim()) return;
    busy.current = true;
    setLoadingAction('open');
    setError(null);
    try {
      const version = await readVersion(path.trim(), toolOptions);
      const recoveryKey = draftKey(employeeId, sessionId, version.path);
      const draft = loadDraft(recoveryKey, version.path);
      accept(version);
      if (draft && draft.text !== version.text) {
        setRemember(true);
        setContent(draft.text);
        setBase(draft.base);
        // Always require review when the remote moved while the editor was away.
        if (draft.base.sha !== version.sha || draft.base.text !== version.text) {
          setReview({ shared: version, mine: draft.text });
        }
        setStatus('Recovered draft. Review before saving.');
      } else {
        if (draft) rememberDraft(recoveryKey, null);
        setStatus('Opened verified version');
      }
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error));
      setStatus('Could not verify this file');
    } finally {
      busy.current = false;
      setLoadingAction(null);
    }
  };

  const searchFiles = useCallback(async () => {
    if (busy.current || loadingAction) return;
    const pattern = filePattern.trim() || '*';
    setLoadingAction('search');
    setError(null);
    setStatus('Searching files...');
    try {
      const result = await p1_fileTools.file(
        {
          action: 'search_paths',
          file_pattern: pattern,
          ...(rootPath.trim() ? { path: rootPath.trim() } : {}),
          max_results: 50,
        },
        'Search remote files for file editor from Console',
        toolOptions
      );
      if (!result.success) {
        throw new Error(result.error || 'Unable to search files.');
      }
      const nextResults = extractSearchResults(result.data ?? result.raw);
      setResults(nextResults);
      setStatus(
        nextResults.length === 1
          ? 'Found 1 file.'
          : `Found ${nextResults.length.toLocaleString()} files.`
      );
    } catch (searchError) {
      setError(searchError instanceof Error ? searchError.message : String(searchError));
      setStatus('File search failed.');
    } finally {
      setLoadingAction(null);
    }
  }, [filePattern, rootPath, toolOptions, loadingAction]);

  const saveFile = async (checkOnly = false) => {
    if (!base || busy.current || loadingAction || filePath !== base.path) return;
    busy.current = true;
    setLoadingAction('save');
    setError(null);
    setStatus('Checking the shared file…');
    try {
      const shared = await readVersion(base.path, toolOptions);
      if (shared.path !== base.path) throw Error('The project path changed. Reopen the registered project.');
      const prior = submitted.current;
      if (shared.text === content || (prior && prior.path === base.path &&
          prior.draft === content && shared.text === prior.merged)) {
        accept(shared);
        setStatus('Verified on the connected computer');
        return;
      }
      if (review && shared.sha !== review.shared.sha) {
        setReview({ shared, mine: content });
        setPending(false);
        setStatus('The shared file changed again. Review the new version.');
        return;
      }
      const merged = review ? content : reconcileText(base.text, content, shared.text);
      if (merged === null) {
        setPending(false);
        setReview({ shared, mine: content });
        setStatus('Conflicting changes need review');
        return;
      }
      if (checkOnly) {
        setPending(false);
        setStatus('Connected. Review and save when ready.');
        return;
      }
      setStatus('Saving and checking the result…');
      submitted.current = { path: shared.path, draft: content, merged };
      const saved = await saveVersion(shared, merged, toolOptions);
      accept(saved);
      setStatus(merged === content ? 'Saved and verified' : 'Combined separate edits and verified the result');
    } catch (error) {
      setPending(true);
      setError(error instanceof Error ? error.message : String(error));
      setStatus('Save unconfirmed. Draft retained in this tab.');
    } finally {
      busy.current = false;
      setLoadingAction(null);
    }
  };

  useEffect(() => {
    if (!hasUnsavedChanges) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    const reconnect = () => { if (pending) void saveFile(true); };
    window.addEventListener('beforeunload', warn);
    window.addEventListener('online', reconnect);
    return () => {
      window.removeEventListener('beforeunload', warn);
      window.removeEventListener('online', reconnect);
    };
  });

  const isBusy = loadingAction !== null;
  const button = 'min-h-10 rounded-lg border border-white/20 px-3 text-xs font-semibold hover:bg-white/10 disabled:opacity-50';

  return (
    <section className="flex h-full min-h-0 w-full flex-col bg-slate-950 text-slate-100">
      <header className="flex min-h-[3.75rem] items-center gap-2 border-b border-white/10 bg-slate-950/95 px-[max(0.75rem,env(safe-area-inset-left))] py-2 pr-[max(0.75rem,env(safe-area-inset-right))] backdrop-blur">
        {onBack ? (
          <button
            type="button"
            onClick={() => {
              if (!hasUnsavedChanges || window.confirm('Leave and discard this draft?')) onBack();
            }}
            className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-white/10 bg-slate-900 text-slate-100 transition hover:border-sky-400/50 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-300/70"
            aria-label="Back"
            title="Back"
          >
            <ArrowLeft className="h-4 w-4" />
          </button>
        ) : null}
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-sky-400/25 bg-sky-400/10 text-sky-100">
            <FileCode2 className="h-4 w-4" />
          </span>
          <div className="min-w-0">
            <h1 className="truncate text-sm font-semibold text-white">File Editor</h1>
            <p className="truncate text-xs text-slate-400">{status}</p>
          </div>
        </div>
        {onOpenChat ? (
          <button
            type="button"
            onClick={onOpenChat}
            className={`inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full border transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-300/70 ${
              chatOpen
                ? 'border-sky-300/60 bg-sky-400/20 text-sky-100'
                : 'border-white/10 bg-slate-900 text-slate-100 hover:border-sky-400/50 hover:text-white'
            }`}
            aria-label="Open chat"
            title="Open chat"
          >
            <MessageCircle className="h-4 w-4" />
          </button>
        ) : null}
      </header>

      <div className="grid flex-1 min-h-0 grid-cols-1 overflow-hidden md:grid-cols-[20rem_minmax(0,1fr)]">
        <aside className="flex min-h-0 flex-col gap-3 border-b border-white/10 bg-slate-950 p-3 md:border-b-0 md:border-r">
          <div className="grid gap-2">
            <label className="text-[11px] font-semibold uppercase tracking-[0.08em] text-slate-500">
              Root path
            </label>
            <input
              value={rootPath}
              onChange={event => setRootPath(event.target.value)}
              placeholder="Optional root, for example /path/to/project"
              className="h-10 rounded-lg border border-white/10 bg-slate-900 px-3 text-sm text-slate-100 outline-none transition placeholder:text-slate-600 focus:border-sky-400/60"
            />
          </div>
          <div className="grid gap-2">
            <label className="text-[11px] font-semibold uppercase tracking-[0.08em] text-slate-500">
              Search pattern
            </label>
            <div className="flex gap-2">
              <input
                value={filePattern}
                onChange={event => setFilePattern(event.target.value)}
                onKeyDown={event => {
                  if (event.key === 'Enter') {
                    void searchFiles();
                  }
                }}
                placeholder="*.tsx"
                className="h-10 min-w-0 flex-1 rounded-lg border border-white/10 bg-slate-900 px-3 text-sm text-slate-100 outline-none transition placeholder:text-slate-600 focus:border-sky-400/60"
              />
              <button
                type="button"
                onClick={() => void searchFiles()}
                disabled={isBusy}
                className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-white/10 bg-slate-900 text-slate-100 transition hover:border-sky-400/50 disabled:cursor-not-allowed disabled:opacity-50"
                aria-label="Search files"
                title="Search files"
              >
                {loadingAction === 'search' ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <FolderSearch className="h-4 w-4" />
                )}
              </button>
            </div>
          </div>
          <div className="min-h-0 flex-1 overflow-auto rounded-lg border border-white/10 bg-slate-900/60">
            {results.length > 0 ? (
              <ul className="divide-y divide-white/5">
                {results.map(result => (
                  <li key={result.path}>
                    <button
                      type="button"
                      onClick={() => void openFile(result.path)}
                      className="block w-full px-3 py-2 text-left text-xs text-slate-300 transition hover:bg-slate-800 hover:text-white"
                      title={result.path}
                    >
                      <span className="line-clamp-2 break-all">{result.path}</span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <div className="flex h-full min-h-32 items-center justify-center px-4 text-center text-xs text-slate-500">
                Search results appear here.
              </div>
            )}
          </div>
        </aside>

        <main className="flex min-h-0 flex-1 flex-col">
          <div className="flex flex-col gap-2 border-b border-white/10 bg-slate-950 p-3 sm:flex-row sm:items-center">
            <input
              readOnly={isBusy || hasUnsavedChanges}
              value={filePath}
              onChange={event => setFilePath(event.target.value)}
              onKeyDown={event => {
                if (event.key === 'Enter') {
                  void openFile();
                }
              }}
              placeholder="Absolute file path"
              className="h-10 min-w-0 flex-1 rounded-lg border border-white/10 bg-slate-900 px-3 text-sm text-slate-100 outline-none transition placeholder:text-slate-600 focus:border-sky-400/60"
            />
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => void openFile()}
                disabled={isBusy}
                className="inline-flex h-10 flex-1 items-center justify-center gap-2 rounded-lg border border-white/10 bg-slate-900 px-3 text-sm font-semibold text-slate-100 transition hover:border-sky-400/50 disabled:cursor-not-allowed disabled:opacity-50 sm:flex-none"
              >
                {loadingAction === 'open' ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                Open
              </button>
              <button
                type="button"
                onClick={() => void saveFile()}
                disabled={isBusy || !base || base.path !== filePath || !hasUnsavedChanges}
                className="inline-flex h-10 flex-1 items-center justify-center gap-2 rounded-lg border border-sky-400/30 bg-sky-400/15 px-3 text-sm font-semibold text-sky-100 transition hover:border-sky-300/60 disabled:cursor-not-allowed disabled:opacity-50 sm:flex-none"
              >
                {loadingAction === 'save' ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Save className="h-4 w-4" />
                )}
                {review ? 'Save resolution' : 'Save'}
              </button>
            </div>
          </div>
          {error ? (
            <div className="border-b border-rose-400/20 bg-rose-950/40 px-3 py-2 text-xs text-rose-100">
              {error}
            </div>
          ) : null}
          {base && hasUnsavedChanges && (
            <div className="max-h-[50%] overflow-auto border-b border-amber-300/25 bg-amber-950/25 p-3 text-sm">
              <div className="flex flex-wrap items-center gap-2">
                <strong role="status" className="mr-auto text-amber-100">
                  {review ? 'Compare changes' : pending ? 'Waiting for verification' : 'Draft in this tab'}
                </strong>
                {pending && <button className={button} disabled={isBusy} onClick={() => void saveFile(true)}>Check again</button>}
                <button className={button} onClick={() => {
                  const a = document.createElement('a');
                  a.href = URL.createObjectURL(new Blob([content], { type: 'text/plain' }));
                  a.download = (base.path.split(/[\\/]/).pop() || 'file') + '.draft.txt';
                  a.click();
                  setTimeout(() => URL.revokeObjectURL(a.href), 30000);
                }}>Download draft</button>
                <button className={button} disabled={isBusy} onClick={() => {
                  if (!window.confirm('Discard this draft and use the last verified version?')) return;
                  accept(review?.shared ?? base);
                  setStatus('Draft discarded');
                }}>{review ? 'Use shared version' : 'Discard draft'}</button>
              </div>
              {key && <label className="flex min-h-10 items-center gap-2 text-xs text-slate-300">
                <input type="checkbox" checked={remember} disabled={isBusy} onChange={event => {
                  if (!event.target.checked && !rememberDraft(key, null)) {
                    setError('Could not clear this tab’s draft.');
                    return;
                  }
                  setRemember(event.target.checked);
                }} />
                Keep draft and original in this tab across reloads. Leave off for sensitive files.
              </label>}
              {review && <>
                <p className="my-2 text-xs text-slate-300">Edit the result below, then save. The shared file stays unchanged until you save.</p>
                <div className="grid gap-2 md:grid-cols-3">
                  {[['Original', base.text], ['Your draft', review.mine], ['Shared version', review.shared.text]].map(([title, text]) => (
                    <label key={title} className="min-w-0 text-xs text-slate-300">{title}
                      <textarea readOnly value={text} className="mt-1 block h-32 w-full resize-y rounded bg-slate-950 p-2 font-mono" />
                    </label>
                  ))}
                </div>
                <div className="mt-2 flex flex-wrap gap-2">
                  <button className={button} disabled={isBusy} onClick={() => setContent(review.mine)}>Start from mine</button>
                  <button className={button} disabled={isBusy} onClick={() => setContent(review.shared.text)}>Start from shared</button>
                </div>
              </>}
            </div>
          )}
          {base && filePath !== base.path && (
            <button className={button} onClick={() => setFilePath(base.path)}>Return to {base.path}</button>
          )}
          <textarea
            readOnly={isBusy || !base || base.path !== filePath}
            value={content}
            onChange={event => setContent(event.target.value)}
            spellCheck={false}
            className="min-h-0 flex-1 resize-none overflow-auto border-0 bg-slate-950 p-4 font-mono text-[13px] leading-6 text-slate-100 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sky-400 placeholder:text-slate-600"
            placeholder="Open a text file to read or edit it."
            aria-label="File contents"
          />
        </main>
      </div>
    </section>
  );
});

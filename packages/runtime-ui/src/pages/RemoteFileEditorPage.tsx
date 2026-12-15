import { p1_fileTools } from '@/generated/tool-client';
import { ArrowLeft, FileCode2, FolderSearch, Loader2, MessageCircle, Save } from 'lucide-react';
import { memo, useCallback, useMemo, useState } from 'react';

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

const extractFileContent = (value: unknown): string => {
  if (!value || typeof value !== 'object') {
    return '';
  }
  const record = value as Record<string, unknown>;
  if (typeof record.content === 'string') {
    return record.content;
  }
  const meta = record._meta;
  if (meta && typeof meta === 'object') {
    const metaRecord = meta as Record<string, unknown>;
    if (typeof metaRecord.content === 'string') {
      return metaRecord.content;
    }
  }
  return '';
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

export const RemoteFileEditorPage = memo(function RemoteFileEditorPage({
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
  const [lastSavedContent, setLastSavedContent] = useState('');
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
  const hasUnsavedChanges = content !== lastSavedContent;

  const openFile = useCallback(
    async (path = filePath) => {
      const trimmedPath = path.trim();
      if (!trimmedPath) {
        setError('Enter a file path first.');
        return;
      }
      setLoadingAction('open');
      setError(null);
      setStatus('Opening file...');
      try {
        const result = await p1_fileTools.file(
          {
            action: 'view',
            file_path: trimmedPath,
          },
          'Open remote file editor file from Console',
          toolOptions
        );
        if (!result.success) {
          throw new Error(result.error || 'Unable to open file.');
        }
        const nextContent = extractFileContent(result.data ?? result.raw);
        setFilePath(trimmedPath);
        setContent(nextContent);
        setLastSavedContent(nextContent);
        setStatus(`Opened ${trimmedPath}`);
      } catch (openError) {
        setError(openError instanceof Error ? openError.message : String(openError));
        setStatus('File open failed.');
      } finally {
        setLoadingAction(null);
      }
    },
    [filePath, toolOptions]
  );

  const searchFiles = useCallback(async () => {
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
  }, [filePattern, rootPath, toolOptions]);

  const saveFile = useCallback(async () => {
    const trimmedPath = filePath.trim();
    if (!trimmedPath) {
      setError('Open a file before saving.');
      return;
    }
    setLoadingAction('save');
    setError(null);
    setStatus('Saving file...');
    try {
      const result = await p1_fileTools.file(
        {
          action: 'update',
          file_path: trimmedPath,
          content,
        },
        'Save remote file editor changes from Console',
        toolOptions
      );
      if (!result.success) {
        throw new Error(result.error || 'Unable to save file.');
      }
      setLastSavedContent(content);
      setStatus(`Saved ${trimmedPath}`);
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : String(saveError));
      setStatus('File save failed.');
    } finally {
      setLoadingAction(null);
    }
  }, [content, filePath, toolOptions]);

  const isBusy = loadingAction !== null;

  return (
    <section className="flex h-full min-h-0 w-full flex-col bg-slate-950 text-slate-100">
      <header className="flex min-h-[3.75rem] items-center gap-2 border-b border-white/10 bg-slate-950/95 px-[max(0.75rem,env(safe-area-inset-left))] py-2 pr-[max(0.75rem,env(safe-area-inset-right))] backdrop-blur">
        {onBack ? (
          <button
            type="button"
            onClick={onBack}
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
                disabled={isBusy || !filePath.trim() || !hasUnsavedChanges}
                className="inline-flex h-10 flex-1 items-center justify-center gap-2 rounded-lg border border-sky-400/30 bg-sky-400/15 px-3 text-sm font-semibold text-sky-100 transition hover:border-sky-300/60 disabled:cursor-not-allowed disabled:opacity-50 sm:flex-none"
              >
                {loadingAction === 'save' ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Save className="h-4 w-4" />
                )}
                Save
              </button>
            </div>
          </div>
          {error ? (
            <div className="border-b border-rose-400/20 bg-rose-950/40 px-3 py-2 text-xs text-rose-100">
              {error}
            </div>
          ) : null}
          <textarea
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

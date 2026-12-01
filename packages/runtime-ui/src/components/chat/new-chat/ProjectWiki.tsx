import { cloneElement, isValidElement, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Components } from 'react-markdown';
import { p1_systemTools } from '../../../generated/tool-client';
import { Dialog } from '../../Dialog';
import { MarkdownRenderer } from '../../MarkdownRenderer';

type WikiPage = {
  path: string;
  title: string;
  description?: string;
  type?: string;
  tags: string[];
};

type WikiDocument = WikiPage & { markdown: string };

type Props = {
  employeeId: string;
  deviceId?: string;
  teamId?: string;
  path: string;
};

const alertClass: Record<string, string> = {
  note: 'border-sky-200 bg-sky-50 text-sky-950',
  tip: 'border-emerald-200 bg-emerald-50 text-emerald-950',
  important: 'border-amber-200 bg-amber-50 text-amber-950',
  warning: 'border-orange-200 bg-orange-50 text-orange-950',
  caution: 'border-red-200 bg-red-50 text-red-950',
};
const alertLabel: Record<string, string> = {
  note: 'Note', tip: 'Tip', important: 'Important', warning: 'Warning', caution: 'Caution',
};

function stripAlert(node: ReactNode): { kind?: string; node: ReactNode } {
  if (typeof node === 'string' || typeof node === 'number') {
    const text = String(node);
    const match = /^\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*/i.exec(text);
    if (!match) return { node };
    return { kind: match[1].toLowerCase(), node: text.slice(match[0].length) };
  }
  if (Array.isArray(node)) {
    if (node.length === 0) return { node };
    const first = stripAlert(node[0]);
    if (!first.kind) return { node };
    return { kind: first.kind, node: [first.node, ...node.slice(1)] };
  }
  if (isValidElement<{ children?: ReactNode }>(node)) {
    const inner = stripAlert(node.props.children);
    if (!inner.kind) return { node };
    return { kind: inner.kind, node: cloneElement(node, undefined, inner.node) };
  }
  return { node };
}

function AlertQuote({ children }: { children?: ReactNode }) {
  const stripped = stripAlert(children);
  if (!stripped.kind) return <blockquote>{children}</blockquote>;
  return <div className={`my-3 rounded-lg border px-3 py-2 text-sm ${alertClass[stripped.kind] ?? 'border-neutral-200 bg-neutral-50 text-neutral-900'}`}>
    <p className="mb-1 font-semibold">{alertLabel[stripped.kind] ?? 'Note'}</p>
    {stripped.node}
  </div>;
}

const groupOrder = ['', 'product', 'code'];
const groupLabel: Record<string, string> = { '': 'Start', product: 'Product', code: 'Code' };
const wikiSplitLayoutQuery = '(min-width: 768px)';

function groupOf(path: string) {
  const slash = path.indexOf('/');
  return slash < 0 ? '' : path.slice(0, slash);
}

function resolveWikiHref(fromPage: string, href: string) {
  const hashAt = href.indexOf('#');
  const pathPart = hashAt < 0 ? href : href.slice(0, hashAt);
  const hash = hashAt < 0 ? '' : href.slice(hashAt + 1);
  if (!pathPart.endsWith('.md') || /^[a-z][a-z0-9+.-]*:/i.test(pathPart)) return undefined;
  const parts = fromPage.split('/').slice(0, -1);
  for (const part of pathPart.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      if (parts.length === 0) return undefined;
      parts.pop();
      continue;
    }
    parts.push(part);
  }
  const page = parts.join('/');
  if (!/^(?:[A-Za-z0-9][A-Za-z0-9_-]{0,80}\/)*[A-Za-z0-9][A-Za-z0-9_-]{0,80}\.md$/.test(page)) return undefined;
  return `#wiki/${page}${hash ? `#${hash}` : ''}`;
}

function linkWikiPages(markdown: string, fromPage: string) {
  return markdown.replace(/(!?)\[([^\]]*)\]\(([^)\s]+)\)/g, (full, image, label, href) => {
    if (image) return full;
    const next = resolveWikiHref(fromPage, href);
    return next ? `[${label}](${next})` : full;
  });
}

function wikiTarget(href: string) {
  if (!href.startsWith('#wiki/')) return undefined;
  const rest = decodeURIComponent(href.slice('#wiki/'.length));
  const hashAt = rest.indexOf('#');
  const path = hashAt < 0 ? rest : rest.slice(0, hashAt);
  const heading = hashAt < 0 ? undefined : rest.slice(hashAt + 1);
  if (!/^(?:[A-Za-z0-9][A-Za-z0-9_-]{0,80}\/)*[A-Za-z0-9][A-Za-z0-9_-]{0,80}\.md$/.test(path)) return undefined;
  return { path, heading };
}

async function requestWiki(props: Props, page?: string) {
  const result = await p1_systemTools.system({
    action: 'read_project_wiki',
    employee_id: props.employeeId,
    path: props.path,
    ...(props.teamId ? { team_id: props.teamId } : {}),
    ...(page ? { page } : {}),
  }, 'Read the project wiki', {
    employeeId: props.employeeId,
    deviceId: props.deviceId,
    userInitiated: true,
    source: 'user',
    userHidden: true,
    persistExecution: false,
  });
  if (!result.success) {
    const details = result.error ?? '';
    if (/only the computer owner|registered project in this team/i.test(details)) {
      throw Error('This account cannot read the wiki on the selected computer.');
    }
    if (/not in this project/i.test(details)) throw Error('That page is not in this project wiki.');
    if (/too many pages/i.test(details)) throw Error('This wiki has too many pages to list.');
    if (result.deferred) throw Error('The project computer is still opening the wiki.');
    throw Error(details || 'Couldn’t load the project wiki.');
  }
  const wiki = result.data && 'project_wiki' in result.data
    ? result.data.project_wiki as { pages: WikiPage[]; page?: WikiDocument } | undefined : undefined;
  if (!wiki) throw Error('Couldn’t load the project wiki.');
  return wiki;
}

export function ProjectWiki({ employeeId, deviceId, teamId, path }: Props) {
  const projectKey = `${employeeId}:${deviceId ?? ''}:${teamId ?? ''}:${path}`;
  const [scope, setScope] = useState(projectKey);
  const [requested, setRequested] = useState<string | undefined>();
  const [heading, setHeading] = useState<string | undefined>();
  const [pages, setPages] = useState<WikiPage[]>([]);
  const [query, setQuery] = useState('');
  const [current, setCurrent] = useState<WikiDocument | undefined>();
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const requestId = useRef(0);
  const articleRef = useRef<HTMLElement>(null);
  const pageButtonRef = useRef<HTMLButtonElement>(null);
  const [splitLayout, setSplitLayout] = useState(() => typeof window !== 'undefined' && window.matchMedia(wikiSplitLayoutQuery).matches);
  const [readerOpen, setReaderOpen] = useState(false);
  const showReader = !splitLayout && readerOpen;
  if (scope !== projectKey) {
    setScope(projectKey);
    setRequested(undefined);
    setHeading(undefined);
    setCurrent(undefined);
    setQuery('');
    setReaderOpen(false);
  }

  useEffect(() => {
    const media = window.matchMedia(wikiSplitLayoutQuery);
    const updateLayout = () => setSplitLayout(media.matches);
    updateLayout();
    media.addEventListener('change', updateLayout);
    return () => media.removeEventListener('change', updateLayout);
  }, []);

  useEffect(() => {
    const id = ++requestId.current;
    setLoading(true);
    setError('');
    void requestWiki({ employeeId, deviceId, teamId, path }, requested).then(wiki => {
      if (requestId.current !== id) return;
      setPages(wiki.pages);
      setCurrent(wiki.page);
      setLoading(false);
    }).catch((reason: unknown) => {
      if (requestId.current !== id) return;
      setError(reason instanceof Error ? reason.message : 'Couldn’t load the project wiki.');
      setLoading(false);
    });
  }, [employeeId, deviceId, teamId, path, requested]);

  const visiblePage = !requested || current?.path === requested ? current : undefined;
  const readerTitle = visiblePage?.title ?? pages.find(page => page.path === requested)?.title ?? 'Wiki';

  useEffect(() => {
    if (showReader) articleRef.current?.focus({ preventScroll: true });
  }, [showReader]);

  useEffect(() => {
    if (!visiblePage) return;
    const article = articleRef.current;
    if (heading) {
      article?.querySelector(`#${CSS.escape(heading)}`)?.scrollIntoView({ block: 'start' });
    } else if (showReader) {
      article?.parentElement?.scrollTo({ top: 0 });
    }
  }, [heading, visiblePage, showReader]);

  const open = (next: string, nextHeading?: string) => {
    setHeading(nextHeading);
    setRequested(next);
    setReaderOpen(true);
  };

  const closeReader = () => {
    setReaderOpen(false);
    pageButtonRef.current?.focus({ preventScroll: true });
  };

  const markdown = visiblePage ? linkWikiPages(visiblePage.markdown, visiblePage.path) : '';
  const components = useMemo<Components>(() => ({
    a: ({ href, children, className }) => {
      const target = typeof href === 'string' ? wikiTarget(href) : undefined;
      if (target) {
        return <a href={href} className={`markdown-link underline underline-offset-2 ${className ?? ''}`} onClick={event => {
          event.preventDefault();
          open(target.path, target.heading);
        }}>{children}</a>;
      }
      if (typeof href === 'string' && href.startsWith('#') && !href.startsWith('#wiki/')) {
        return <a href={href} className={className} onClick={event => {
          event.preventDefault();
          const anchor = href.slice(1);
          if (anchor) articleRef.current?.querySelector(`#${CSS.escape(anchor)}`)?.scrollIntoView({ block: 'start' });
        }}>{children}</a>;
      }
      const external = typeof href === 'string' && /^https?:/i.test(href);
      return <a href={href} className={`markdown-link underline underline-offset-2 ${className ?? ''}`} target={external ? '_blank' : undefined} rel={external ? 'noreferrer noopener' : undefined}>{children}</a>;
    },
    blockquote: ({ children }) => <AlertQuote>{children}</AlertQuote>,
    div: ({ className, children, node: _node, ...props }) => {
      void _node;
      const names = typeof className === 'string' ? className : '';
      const kind = /markdown-alert-([a-z]+)/.exec(names)?.[1];
      if (!kind) return <div className={className} {...props}>{children}</div>;
      return <div className={`my-3 rounded-lg border px-3 py-2 text-sm ${alertClass[kind] ?? 'border-neutral-200 bg-neutral-50 text-neutral-900'}`} {...props}>{children}</div>;
    },
  }), []);

  const groups = new Map<string, WikiPage[]>();
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  for (const page of pages) {
    const searchable = [page.title, page.path, page.description, ...page.tags].join(' ').toLowerCase();
    if (terms.some(term => searchable.includes(term) === false)) continue;
    const group = groupOf(page.path);
    groups.set(group, [...(groups.get(group) ?? []), page]);
  }
  const orderedGroups = [...groups.keys()].sort((a, b) => {
    const ai = groupOrder.indexOf(a);
    const bi = groupOrder.indexOf(b);
    return (ai < 0 ? groupOrder.length : ai) - (bi < 0 ? groupOrder.length : bi) || a.localeCompare(b);
  });

  const status = error
    ? <p role="alert" className="text-sm text-[var(--aglit-color-danger)]">{error}</p>
    : (loading || requested) && !visiblePage
      ? <p role="status" className="text-sm text-[var(--aglit-color-secondary)]">Opening the wiki…</p>
      : null;
  const article = <article ref={articleRef} tabIndex={showReader ? -1 : undefined} className="min-w-0">
    {status}
    {visiblePage && <>
      <h1 className="text-2xl font-semibold text-[var(--aglit-color-text)]">{visiblePage.title}</h1>
      {visiblePage.description && <p className="mt-2 text-sm text-[var(--aglit-color-secondary)]">{visiblePage.description}</p>}
      <div className="mt-4 text-sm text-[var(--aglit-color-text)]">
        <MarkdownRenderer content={markdown} components={components} />
      </div>
    </>}
  </article>;

  return <div className="grid gap-6 px-4 py-4 sm:px-6 md:grid-cols-[15rem_minmax(0,1fr)]">
    <nav aria-label="Wiki pages" className="min-w-0 md:sticky md:top-0 md:max-h-[calc(100vh-8rem)] md:self-start md:overflow-y-auto">
      {pages.length > 0 && <input type="search" aria-label="Search wiki pages" placeholder="Search wiki pages"
        value={query} onChange={event => setQuery(event.currentTarget.value)}
        className="mb-4 min-h-11 w-full rounded-md border border-[var(--aglit-color-border)] bg-transparent px-2 text-base text-[var(--aglit-color-text)]" />}
      {pages.length > 0 && groups.size === 0 && <p role="status" className="text-sm text-[var(--aglit-color-secondary)]">No matching wiki pages.</p>}
      {!splitLayout && !showReader && pages.length === 0 && status}
      {pages.length === 0 && !loading && !error && <p className="text-sm text-[var(--aglit-color-secondary)]">No pages in .aglit/wiki yet.</p>}
      {orderedGroups.map(group => <div key={group || 'start'} className="mb-4">
        <h2 className="px-2 text-xs font-semibold text-[var(--aglit-color-secondary)]">{groupLabel[group] ?? group}</h2>
        <ul className="mt-1">
          {groups.get(group)?.map(page => <li key={page.path}>
            <button type="button" aria-current={page.path === visiblePage?.path ? 'page' : undefined}
              aria-haspopup={splitLayout ? undefined : 'dialog'} onClick={event => {
                pageButtonRef.current = event.currentTarget;
                open(page.path);
              }}
              className="block min-h-11 w-full rounded-md px-2 text-left text-sm text-[var(--aglit-color-text)] hover:bg-[var(--aglit-color-raised)] aria-[current=page]:bg-[var(--aglit-color-raised)] aria-[current=page]:font-semibold">
              <span className="flex min-h-11 items-center">{page.title}</span>
            </button>
          </li>)}
        </ul>
      </div>)}
    </nav>
    {splitLayout ? article : showReader && <Dialog isOpen onClose={closeReader} title={readerTitle} showHeaderIcon={false} sheetOnCompact={false} fullScreen
      className="[&>div:first-child>button]:!text-[var(--aglit-color-text)] [&>div:first-child_h2]:!text-[var(--aglit-color-text)]">
      {article}
    </Dialog>}
  </div>;
}

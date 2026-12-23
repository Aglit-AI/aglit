import { useEffect, useRef, useState } from 'react';
import { Check, ChevronLeft, Copy, ExternalLink, Maximize, Minimize, Monitor, RotateCw, Shapes, X } from 'lucide-react';
import type { ProjectSurface } from '@aglit-ai/types';
import { openExternalUrl } from '../../../utils/externalLinks';
import { isLocalPage, localPageFrameUrl, localPageOrigin, useProjectPageRelay } from './projectPageRelay';

export type StreamPaneView = 'project' | 'device';

const viewKey = (url: string) => `aglit:project-surface-view:${url}`;

/** Remembers, per project page, whether this viewer last looked at the project or the device. */
export function useStreamPaneView(surface: ProjectSurface | null): [StreamPaneView, (view: StreamPaneView) => void] {
  const [chosen, setChosen] = useState<{ url: string; view: StreamPaneView } | null>(null);
  if (!surface) return ['device', () => {}];
  let view: StreamPaneView = 'project';
  if (chosen?.url === surface.url) view = chosen.view;
  else {
    try {
      if (window.localStorage.getItem(viewKey(surface.url)) === 'device') view = 'device';
    } catch {
      // Storage can be blocked; the choice then lasts for this page only.
    }
  }
  return [view, next => {
    setChosen({ url: surface.url, view: next });
    try {
      window.localStorage.setItem(viewKey(surface.url), next);
    } catch {
      // See above.
    }
  }];
}

/** A page on the Console's own origin could reach the Console through allow-same-origin. */
function embeddable(page: string, local: ProjectSurface['local']): boolean {
  if (!URL.canParse(page)) return false;
  if (isLocalPage(page)) return Boolean(localPageOrigin(local));
  const url = new URL(page);
  return url.protocol === 'https:' && url.origin !== window.location.origin;
}

export function embeddableSurface(surface: ProjectSurface | null | undefined): ProjectSurface | null {
  if (!surface) return null;
  // A localhost page only opens in Production; elsewhere start on the first environment that can be shown.
  const url = [surface.url, surface.environments?.dev, surface.environments?.staging, surface.environments?.production]
    .find(page => page && embeddable(page, surface.local));
  return url ? url === surface.url ? surface : { ...surface, url } : null;
}

const ENVIRONMENT_LABELS = [['dev', 'Dev'], ['staging', 'Staging'], ['production', 'Prod']] as const;
const environmentKey = (url: string) => `aglit:project-surface-environment:${url}`;

const barButton = 'inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-[#d4d4d4] hover:bg-[#262626] hover:text-[#ffffff] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/80';

/**
 * Device is the shared computer: one screen everyone sees. Project is the product itself,
 * running in this viewer's own browser.
 */
export function ProjectSurfacePane({ surface, view, onViewChange, onBack, floating = false, expanded, onExpandedChange }: {
  surface: ProjectSurface;
  view: StreamPaneView;
  onViewChange(view: StreamPaneView): void;
  onBack?: () => void;
  /** The switch floats over the device instead of taking a row above it. */
  floating?: boolean;
  /** Hosts with their own full-window layout drive it here; others use the browser's full screen. */
  expanded?: boolean;
  onExpandedChange?(expanded: boolean): void;
}) {
  const showProject = view === 'project';
  // Load on first use, then keep the page mounted so switching to the device does not restart it.
  const [opened, setOpened] = useState(showProject);
  if (showProject && !opened) setOpened(true);
  const [reload, setReload] = useState(0);
  const [loaded, setLoaded] = useState('');
  const frame = useRef<HTMLIFrameElement>(null);
  const bar = useRef<HTMLDivElement>(null);

  const environments = ENVIRONMENT_LABELS.flatMap(([id, label]) => {
    const url = surface.environments?.[id];
    return url && embeddable(url, surface.local) ? [{ id, label, url }] : [];
  });
  const [environment, setEnvironment] = useState<string | null>(() => {
    try { return window.localStorage.getItem(environmentKey(surface.url)); } catch { return null; }
  });
  const page = environments.find(entry => entry.id === environment)?.url ?? surface.url;
  const isLocal = isLocalPage(page);
  const frameUrl = isLocal ? localPageFrameUrl(surface.local, page) ?? undefined : page;
  useProjectPageRelay(frame, isLocal ? surface.local : undefined);
  const [copy, setCopy] = useState<{ page: string; ok: boolean } | null>(null);
  const copyResult = copy?.page === page ? copy : null;
  const copyLabel = !copyResult ? 'Copy link' : copyResult.ok ? 'Link copied' : 'Could not copy the link';

  const [browserFullscreen, setBrowserFullscreen] = useState(false);
  const isExpanded = showProject && (onExpandedChange ? Boolean(expanded) : browserFullscreen);
  const setExpanded = (next: boolean) => {
    if (onExpandedChange) onExpandedChange(next);
    else if (next) void bar.current?.parentElement?.requestFullscreen().catch(error => console.warn('[project-surface] full screen refused', error));
    else if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
  };
  useEffect(() => {
    const update = () => setBrowserFullscreen(Boolean(document.fullscreenElement && document.fullscreenElement === bar.current?.parentElement));
    document.addEventListener('fullscreenchange', update);
    return () => document.removeEventListener('fullscreenchange', update);
  }, []);
  useEffect(() => {
    if (!isExpanded || !onExpandedChange) return;
    const close = (event: KeyboardEvent) => { if (event.key === 'Escape' && !event.defaultPrevented) onExpandedChange(false); };
    window.addEventListener('keydown', close);
    return () => window.removeEventListener('keydown', close);
  }, [isExpanded, onExpandedChange]);

  return <>
    {/* Everything starts at the left: the hosts keep their own buttons at the top right.
        Literal colors, because the bar stays dark while the theme remaps black and white. */}
    <div ref={bar} className={`relative z-40 flex min-h-12 shrink-0 items-center gap-1 px-2 ${floating && !showProject ? '' : 'bg-[#000]'} ${
      // On phones the floating switch sits at the right, clear of the stream's buttons. Keep it there in both views.
      floating ? '[html[data-aglit-mobile-layout=true]_&]:flex-row-reverse' : ''}`}
      style={{ paddingTop: 'max(var(--aglit-native-safe-area-top, 0px), env(safe-area-inset-top, 0px))' }}>
      {onBack && <button type="button" className={barButton} onClick={onBack} aria-label="Back" title="Back">
        <ChevronLeft size={20} aria-hidden="true" />
      </button>}
      <div role="group" aria-label="Show" className={`pointer-events-auto flex shrink-0 rounded-lg p-0.5 ${showProject ? 'bg-[#262626]' : 'bg-[#171717]/80'}`}>
        {([['project', 'Project', Shapes], ['device', 'Device', Monitor]] as const).map(([id, label, Icon]) =>
          <button key={id} type="button" aria-pressed={view === id} aria-label={label} title={label} onClick={() => {
            onViewChange(id);
            if (id === 'project') frame.current?.focus();
          }}
            className={`inline-flex h-8 items-center gap-1.5 rounded-md px-3 text-[13px] [html[data-aglit-mobile-layout=true]_&]:h-10 font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/80 ${
              view === id ? 'bg-[#f5f5f5] text-[#171717]' : 'text-[#d4d4d4] hover:text-[#ffffff]'}`}>
            <Icon size={15} aria-hidden="true" />
            {/* A phone has no room for these words beside the environment menu. */}
            <span className={environments.length > 1 ? '[html[data-aglit-mobile-layout=true]_&]:hidden' : undefined}>{label}</span>
          </button>)}
      </div>
      {showProject && <>
        {environments.length > 1 && <select value={environments.find(entry => entry.url === page)?.id} aria-label="Environment" title="Environment"
          onChange={event => {
            setEnvironment(event.target.value);
            try { window.localStorage.setItem(environmentKey(surface.url), event.target.value); } catch { /* Kept for this page only. */ }
          }}
          className="h-9 shrink-0 rounded-lg border-0 bg-[#262626] px-2 text-[13px] font-medium text-[#f5f5f5] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/80 [html[data-aglit-mobile-layout=true]_&]:h-10">
          {environments.map(entry => <option key={entry.id} value={entry.id}>{entry.label}</option>)}
        </select>}
        {(onExpandedChange || document.fullscreenEnabled) && <button type="button" className={barButton} onClick={() => setExpanded(!isExpanded)}
          aria-label={isExpanded ? 'Exit full screen' : 'Enter full screen'} title={isExpanded ? 'Exit full screen' : 'Enter full screen'}>
          {isExpanded ? <Minimize size={16} aria-hidden="true" /> : <Maximize size={16} aria-hidden="true" />}
        </button>}
        <button type="button" className={barButton} onClick={() => setReload(value => value + 1)}
          aria-label={`Reload ${surface.title}`} title="Reload"><RotateCw size={16} aria-hidden="true" /></button>
        {/* A localhost page has no address of its own to share: it only opens inside the Console. */}
        {!isLocal && <>
        <a className={barButton} href={page} target="_blank" rel="noopener noreferrer"
          aria-label={`Open ${surface.title} in a new tab`} title="Open in a new tab"
          onClick={event => { if (openExternalUrl(page)) event.preventDefault(); }}>
          <ExternalLink size={16} aria-hidden="true" /></a>
        <button type="button" className={`${barButton} [html[data-aglit-mobile-layout=true]_&]:hidden`}
          aria-label={copyLabel} title={copyLabel}
          onClick={() => {
            const show = (ok: boolean) => {
              setCopy({ page, ok });
              setTimeout(() => setCopy(null), 2000);
            };
            void navigator.clipboard.writeText(page).then(() => show(true), error => {
              console.warn('[project-surface] copy refused', error);
              show(false);
            });
          }}>
          {!copyResult ? <Copy size={16} aria-hidden="true" /> : copyResult.ok ? <Check size={16} aria-hidden="true" /> : <X size={16} aria-hidden="true" />}
        </button>
        </>}
      </>}
    </div>
    {showProject && loaded !== `${page}:${reload}` && <p role="status"
      className="pointer-events-none absolute inset-x-0 top-1/2 z-10 text-center text-sm text-[#a3a3a3]">Loading {surface.title}…</p>}
    {opened && <iframe ref={frame} key={`${page}:${reload}`} src={frameUrl} title={surface.title}
      hidden={!showProject}
      onLoad={() => setLoaded(`${page}:${reload}`)}
      className={`min-h-0 w-full flex-1 border-0 bg-[#000] ${showProject ? 'block' : 'hidden'}`}
      sandbox="allow-scripts allow-same-origin allow-forms allow-modals allow-popups allow-popups-to-escape-sandbox allow-pointer-lock allow-downloads"
      allow="autoplay; fullscreen; gamepad" referrerPolicy="strict-origin-when-cross-origin" />}
  </>;
}

import { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, ChevronLeft, Copy, ExternalLink, Maximize, Minimize, Monitor, RotateCw, Shapes, X } from 'lucide-react';
import type { ProjectSurface } from '@aglit-ai/types';
import { useProjectControl } from './useProjectControl';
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

const ENVIRONMENT_DOTS: Record<string, string> = { dev: 'bg-[#60a5fa]', staging: 'bg-[#fbbf24]', production: 'bg-[#4ade80]' };

// Compact for a pointer, full touch size on phones.
const barButton = 'inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-[#a3a3a3] transition-colors hover:bg-[#ffffff]/10 hover:text-[#ffffff] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/80 [html[data-aglit-mobile-layout=true]_&]:h-11 [html[data-aglit-mobile-layout=true]_&]:w-11';

/**
 * Device is the shared computer: one screen everyone sees. Project is the product itself,
 * running in this viewer's own browser.
 */
export function ProjectSurfacePane({ surface, controlSession, view, onViewChange, onBack, floating = false, expanded, onExpandedChange }: {
  surface: ProjectSurface;
  controlSession?: string;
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
  const [reviewControl, setReviewControl] = useState(false);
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
  const control = useProjectControl(frame, showProject ? surface.local : undefined, controlSession, `${page}:${reload}`, isLocal ? undefined : page);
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
    <div ref={bar} className={`relative z-40 flex min-h-12 shrink-0 items-center gap-1.5 px-2 ${floating && !showProject ? '' : 'border-b border-[#ffffff]/10 bg-[#171717]'} ${
      // On phones the floating switch sits at the right, clear of the stream's buttons. Keep it there in both views.
      floating ? '[html[data-aglit-mobile-layout=true]_&]:flex-row-reverse' : ''}`}
      style={{ paddingTop: 'max(var(--aglit-native-safe-area-top, 0px), env(safe-area-inset-top, 0px))' }}>
      {onBack && <button type="button" className={barButton} onClick={onBack} aria-label="Back" title="Back">
        <ChevronLeft size={20} aria-hidden="true" />
      </button>}
      <div role="group" aria-label="Show" className={`pointer-events-auto flex shrink-0 rounded-lg p-0.5 ${showProject ? 'bg-[#ffffff]/[0.07]' : 'bg-[#171717]/80'}`}>
        {([['project', 'Project', Shapes], ['device', 'Device', Monitor]] as const).map(([id, label, Icon]) =>
          <button key={id} type="button" aria-pressed={view === id} aria-label={label} title={label} onClick={() => {
            onViewChange(id);
            if (id === 'project') frame.current?.focus();
          }}
            className={`inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-[13px] transition-colors [html[data-aglit-mobile-layout=true]_&]:h-10 font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/80 ${
              view === id ? 'bg-[#ffffff]/[0.16] text-[#ffffff]' : 'text-[#a3a3a3] hover:text-[#ffffff]'}`}>
            <Icon size={15} aria-hidden="true" />
            {/* A phone has no room for these words beside the environment menu. */}
            <span className={environments.length > 1 ? '[html[data-aglit-mobile-layout=true]_&]:hidden' : undefined}>{label}</span>
          </button>)}
      </div>
      {showProject && <>
        {control.available && <button type="button" aria-pressed={control.enabled}
          className={`pointer-events-auto shrink-0 rounded-lg px-2 py-2 text-xs font-medium ${control.enabled ? 'bg-amber-300 text-black' : 'bg-white/10 text-white'}`}
          title="Allow this chat to read, click and edit the project page"
          onClick={() => control.enabled ? control.toggle() : setReviewControl(true)}>
          {control.enabled ? 'Stop control' : control.failed ? 'Retry control' : 'Agent control'}
        </button>}
        {environments.length > 1 && <div className="relative flex shrink-0 items-center">
          <span aria-hidden="true" className={`pointer-events-none absolute left-2.5 h-1.5 w-1.5 rounded-full ${ENVIRONMENT_DOTS[environments.find(entry => entry.url === page)?.id ?? ''] ?? ''}`} />
          <select value={environments.find(entry => entry.url === page)?.id} aria-label="Environment" title="Environment"
          onChange={event => {
            setEnvironment(event.target.value);
            try { window.localStorage.setItem(environmentKey(surface.url), event.target.value); } catch { /* Kept for this page only. */ }
          }}
          className="h-8 appearance-none rounded-lg border-0 bg-[#ffffff]/[0.07] bg-none pl-[22px] pr-7 text-[13px] font-medium text-[#f5f5f5] transition-colors hover:bg-[#ffffff]/[0.12] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/80 [html[data-aglit-mobile-layout=true]_&]:h-10">
          {environments.map(entry => <option key={entry.id} value={entry.id} className="bg-[#171717] text-[#f5f5f5]">{entry.label}</option>)}
          </select>
          <ChevronDown size={14} aria-hidden="true" className="pointer-events-none absolute right-2 text-[#a3a3a3]" />
        </div>}
        <span aria-hidden="true" className="mx-0.5 h-4 w-px shrink-0 bg-[#ffffff]/15 [html[data-aglit-mobile-layout=true]_&]:hidden" />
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
    {control.enabled && control.review && <div role="group" aria-label="JavaScript permission"
      className="relative z-40 bg-[#252525] p-3 text-sm text-white">
      Run this JavaScript with your project account? It can read private data and make changes.
      <pre dir="ltr" className="my-2 max-h-32 overflow-auto whitespace-pre-wrap break-all rounded bg-black p-2">{control.review.code}</pre>
      <button type="button" className="rounded-lg px-3 py-2" onClick={() => control.review?.decide(false)}>Decline</button>
      <button type="button" className="rounded-lg bg-white px-3 py-2 text-black"
        onClick={() => control.review?.decide(true)}>Run once</button>
    </div>}
    {control.available && reviewControl && <div role="group" aria-label="Allow agent control"
      className="relative z-40 flex flex-wrap items-center gap-2 bg-[#252525] px-3 py-2 text-sm text-white">
      <span className="flex-1">Allow this chat to read, click and type on {surface.title}? Actions can change your data.</span>
      <button type="button" className="rounded-lg px-3 py-2" onClick={() => setReviewControl(false)}>Cancel</button>
      <button type="button" className="rounded-lg bg-white px-3 py-2 text-black"
        onClick={() => { setReviewControl(false); control.toggle(); }}>Allow this view</button>
    </div>}
    {showProject && loaded !== `${page}:${reload}` && <p role="status"
      className={surface.title === 'World' ? 'sr-only' : 'pointer-events-none absolute inset-x-0 top-1/2 z-10 text-center text-sm text-[#a3a3a3]'}>Loading {surface.title}…</p>}
    {opened && <iframe ref={frame} data-control-status={!controlSession ? 'no-chat' : !surface.local ? 'no-source' : control.available ? 'ready' : 'waiting'} key={`${page}:${reload}`} src={frameUrl} title={surface.title}
      hidden={!showProject}
      onLoad={() => { control.loaded(); setReviewControl(false); setLoaded(`${page}:${reload}`); }}
      className={`min-h-0 w-full flex-1 border-0 bg-[#000] ${showProject ? 'block' : 'hidden'}`}
      sandbox="allow-scripts allow-same-origin allow-forms allow-modals allow-popups allow-popups-to-escape-sandbox allow-pointer-lock allow-downloads"
      allow="autoplay; fullscreen; gamepad" referrerPolicy="strict-origin-when-cross-origin" />}
  </>;
}

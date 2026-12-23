import { useRef, useState } from 'react';
import { ChevronLeft, ExternalLink, Monitor, RotateCw, Shapes } from 'lucide-react';
import type { ProjectSurface } from '@aglit-ai/types';
import { openExternalUrl } from '../../../utils/externalLinks';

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
export function embeddableSurface(surface: ProjectSurface | null | undefined): ProjectSurface | null {
  if (!surface || !URL.canParse(surface.url)) return null;
  const url = new URL(surface.url);
  return url.protocol === 'https:' && url.origin !== window.location.origin ? surface : null;
}

const barButton = 'inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-[#d4d4d4] hover:bg-[#262626] hover:text-[#ffffff] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/80';

/**
 * Device is the shared computer: one screen everyone sees. Project is the product itself,
 * running in this viewer's own browser.
 */
export function ProjectSurfacePane({ surface, view, onViewChange, onBack, floating = false }: {
  surface: ProjectSurface;
  view: StreamPaneView;
  onViewChange(view: StreamPaneView): void;
  onBack?: () => void;
  /** The switch floats over the device instead of taking a row above it. */
  floating?: boolean;
}) {
  const showProject = view === 'project';
  // Load on first use, then keep the page mounted so switching to the device does not restart it.
  const [opened, setOpened] = useState(showProject);
  if (showProject && !opened) setOpened(true);
  const [reload, setReload] = useState(0);
  const [loadedReload, setLoadedReload] = useState(-1);
  const frame = useRef<HTMLIFrameElement>(null);

  return <>
    {/* Everything starts at the left: the hosts keep their own buttons at the top right.
        Literal colors, because the bar stays dark while the theme remaps black and white. */}
    <div className={`relative z-40 flex min-h-12 shrink-0 items-center gap-1 px-2 ${floating && !showProject ? '' : 'bg-[#000]'} ${
      // On phones the floating switch sits at the right, clear of the stream's buttons. Keep it there in both views.
      floating ? '[html[data-aglit-mobile-layout=true]_&]:flex-row-reverse' : ''}`}
      style={{ paddingTop: 'max(var(--aglit-native-safe-area-top, 0px), env(safe-area-inset-top, 0px))' }}>
      {onBack && <button type="button" className={barButton} onClick={onBack} aria-label="Back" title="Back">
        <ChevronLeft size={20} aria-hidden="true" />
      </button>}
      <div role="group" aria-label="Show" className={`pointer-events-auto flex shrink-0 rounded-lg p-0.5 ${showProject ? 'bg-[#262626]' : 'bg-[#171717]/80'}`}>
        {([['project', 'Project', Shapes], ['device', 'Device', Monitor]] as const).map(([id, label, Icon]) =>
          <button key={id} type="button" aria-pressed={view === id} onClick={() => {
            onViewChange(id);
            if (id === 'project') frame.current?.focus();
          }}
            className={`inline-flex h-8 items-center gap-1.5 rounded-md px-3 text-[13px] [html[data-aglit-mobile-layout=true]_&]:h-10 font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/80 ${
              view === id ? 'bg-[#f5f5f5] text-[#171717]' : 'text-[#d4d4d4] hover:text-[#ffffff]'}`}>
            <Icon size={15} aria-hidden="true" />{label}
          </button>)}
      </div>
      {showProject && <>
        <button type="button" className={barButton} onClick={() => setReload(value => value + 1)}
          aria-label={`Reload ${surface.title}`} title="Reload"><RotateCw size={16} aria-hidden="true" /></button>
        <a className={barButton} href={surface.url} target="_blank" rel="noopener noreferrer"
          aria-label={`Open ${surface.title} in a new tab`} title="Open in a new tab"
          onClick={event => { if (openExternalUrl(surface.url)) event.preventDefault(); }}>
          <ExternalLink size={16} aria-hidden="true" /></a>
      </>}
    </div>
    {showProject && loadedReload !== reload && <p role="status"
      className="pointer-events-none absolute inset-x-0 top-1/2 z-10 text-center text-sm text-[#a3a3a3]">Loading {surface.title}…</p>}
    {opened && <iframe ref={frame} key={`${surface.url}:${reload}`} src={surface.url} title={surface.title}
      hidden={!showProject}
      onLoad={() => setLoadedReload(reload)}
      className={`min-h-0 w-full flex-1 border-0 bg-[#000] ${showProject ? 'block' : 'hidden'}`}
      sandbox="allow-scripts allow-same-origin allow-forms allow-modals allow-popups allow-popups-to-escape-sandbox allow-pointer-lock allow-downloads"
      allow="autoplay; fullscreen; gamepad" referrerPolicy="strict-origin-when-cross-origin" />}
  </>;
}

import { ProjectSurfacePane, embeddableSurface, useStreamPaneView } from '../components/chat/dialog/ProjectSurfacePane';

/** `?surface=project-surface&url=https://…` shows any framable page in the Project / Device pane. */
export default function ProjectSurfacePreview() {
  const surface = embeddableSurface({
    title: 'Project page',
    url: new URLSearchParams(window.location.search).get('url') ?? 'https://example.com/',
  });
  const [view, setView] = useStreamPaneView(surface);
  if (!surface) return <p role="alert">Use an https page on another site.</p>;
  return <main className="relative flex h-dvh flex-col bg-black">
    <ProjectSurfacePane surface={surface} view={view} onViewChange={setView} onBack={() => {}} />
    {view === 'device' && <div className="grid min-h-0 flex-1 place-items-center text-sm text-white/60">The live device picture goes here.</div>}
  </main>;
}

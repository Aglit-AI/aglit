import { StreamParticipantCursor } from './StreamParticipantCursor';
import { useCallback, useEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type RefObject } from 'react';
import type { StreamCollaborationState, StreamControlRevoked, StreamPoint } from '../../../../../desktop-app/shared/remote-media/streamCollaboration';
import type { RemoteDesktopInputControlUiState } from './remoteDesktopInputControl';
import { getContainedMediaContentRect } from './mediaContentRect';
import type { RemoteDesktopInputTransport } from './cloudflareRealtimeProtocol';

export function useStreamCollaboration(channel: RemoteDesktopInputTransport | null, connected: boolean,
  onControl: (state: RemoteDesktopInputControlUiState) => void) {
  const [state, setState] = useState<StreamCollaborationState | null>(null);
  const [drawing, setDrawing] = useState(false);
  useEffect(() => {
    setState(null);
    setDrawing(false);
    if (!channel || !connected || !('addEventListener' in channel)) return;
    const nativeChannel = channel as RTCDataChannel;
    const message = (event: MessageEvent) => {
      let next: StreamCollaborationState;
      try { next = JSON.parse(String(event.data)); } catch { return; }
      const notice = next as unknown as StreamControlRevoked;
      if (notice?.type === 'inputControlRevoked') {
        // Another viewer took control. This viewer keeps watching; only input control moves.
        setState(null);
        onControl({ connectedEmails: [], hasControl: false,
          ownerEmail: typeof notice.takenByEmail === 'string' ? notice.takenByEmail : null });
        return;
      }
      if (next?.type !== 'streamCollaboration' || !Array.isArray(next.viewers) || !Array.isArray(next.strokes)) return;
      setState(next);
      onControl({
        connectedEmails: [
          ...next.viewers.map(viewer => viewer.email).filter((email): email is string => Boolean(email)),
          ...(Array.isArray(next.watcherEmails) ? next.watcherEmails : []),
        ],
        viewerEmail: next.viewers.find(viewer => viewer.id === next.selfId)?.email ?? null,
        connectedViewerCount: next.viewers.length,
        distinctViewerCount: next.distinctViewerCount ??
          new Set(next.viewers.map(viewer => viewer.email?.trim().toLowerCase() || viewer.id)).size,
        hasControl: next.ownerId === next.selfId, ownerEmail: next.viewers.find(viewer => viewer.id === next.ownerId)?.email ?? null });
    };
    const ping = () => { if (channel.readyState === 'open') channel.send(JSON.stringify({type:'streamPresence', point:null})); };
    nativeChannel.addEventListener('message', message);
    nativeChannel.addEventListener('open', ping);
    ping();
    return () => { nativeChannel.removeEventListener('message', message); nativeChannel.removeEventListener('open', ping); };
  }, [channel, connected, onControl]);
  const send = useCallback((packet: Record<string, unknown>) => {
    if (channel?.readyState === 'open' && channel.bufferedAmount < 64 * 1024) channel.send(JSON.stringify(packet));
  }, [channel]);
  return { state, send, drawing, setDrawing };
}

const color = (id: string) => `hsl(${Array.from(id).reduce((n, c) => (n * 31 + c.charCodeAt(0)) % 360, 0)} 75% 48%)`;
export function StreamCollaborationOverlay({state, send, surface, video, drawing, onStopDrawing}: {
  state: StreamCollaborationState | null; send(packet: Record<string, unknown>): void;
  surface: RefObject<HTMLDivElement | null>; video: RefObject<HTMLVideoElement | null>;
  drawing: boolean; onStopDrawing?: () => void;
}) {
  const [rect, setRect] = useState({left:0,top:0,width:0,height:0});
  const stroke = useRef<string | null>(null);
  useEffect(() => { stroke.current = null; }, [drawing]);
  const lastMove = useRef(0);
  const lastDraw = useRef(0);
  useEffect(() => {
    const container = surface.current, media = video.current;
    if (!container || !media || !state) return;
    const update = () => {
      const parent = container.getBoundingClientRect();
      const content = getContainedMediaContentRect(media.getBoundingClientRect(), {width:media.videoWidth,height:media.videoHeight});
      setRect({left:content.left-parent.left,top:content.top-parent.top,width:content.width,height:content.height});
      return content;
    };
    const move = (event: PointerEvent) => {
      if (Date.now()-lastMove.current < 40) return;
      lastMove.current = Date.now();
      const content = update();
      const point = {x:(event.clientX-content.left)/content.width,y:(event.clientY-content.top)/content.height};
      if (point.x>=0 && point.x<=1 && point.y>=0 && point.y<=1) send({type:'streamPresence',point});
    };
    const leave = () => send({type:'streamPresence',point:null});
    const observer = new ResizeObserver(update); observer.observe(container); observer.observe(media);
    container.addEventListener('pointermove', move, {passive:true}); container.addEventListener('pointerleave', leave);
    media.addEventListener('loadedmetadata', update); update();
    return () => { observer.disconnect(); container.removeEventListener('pointermove',move);
      container.removeEventListener('pointerleave',leave); media.removeEventListener('loadedmetadata',update); };
  }, [surface, video, Boolean(state), send]);
  if (!state) return null;
  const drawPoint = (event: React.PointerEvent<SVGSVGElement>): StreamPoint => {
    const box = event.currentTarget.getBoundingClientRect();
    return {x:Math.max(0,Math.min(1,(event.clientX-box.left)/box.width)),y:Math.max(0,Math.min(1,(event.clientY-box.top)/box.height))};
  };
  // Banner buttons must not reach the remote desktop as clicks.
  const keepLocal = {
    onPointerDown: (event: ReactPointerEvent) => event.stopPropagation(),
    onPointerUp: (event: ReactPointerEvent) => event.stopPropagation(),
    onMouseDown: (event: ReactMouseEvent) => event.stopPropagation(),
    onMouseUp: (event: ReactMouseEvent) => event.stopPropagation(),
  };
  return <>
    {drawing ? (
      <div className="pointer-events-none absolute inset-x-4 z-[78] flex justify-center"
        style={{top:'calc(max(var(--aglit-native-safe-area-top, 0px), env(safe-area-inset-top, 0px)) + 3.5rem)'}}>
        <div role="status" className="pointer-events-auto flex flex-wrap items-center justify-center gap-x-3 gap-y-1 aglit-stream-status-pill rounded-2xl border px-3 py-1.5 text-[13px] shadow-lg backdrop-blur-sm"
          {...keepLocal} onClick={event => event.stopPropagation()}>
          <span className="font-semibold">Annotation mode is on</span>
          <button type="button" className="shrink-0 aglit-stream-action-pill rounded-full border px-2.5 py-0.5 text-[12px] font-semibold transition"
            {...keepLocal} onClick={event => { event.preventDefault(); event.stopPropagation(); send({type:'streamClear'}); }}>
            Clear
          </button>
          {onStopDrawing ? (
            <button type="button" className="shrink-0 aglit-stream-action-pill rounded-full border px-2.5 py-0.5 text-[12px] font-semibold transition"
              {...keepLocal} onClick={event => { event.preventDefault(); event.stopPropagation(); onStopDrawing(); }}>
              Turn off
            </button>
          ) : null}
        </div>
      </div>
    ) : null}
    <div className="pointer-events-none absolute z-[75] overflow-hidden" style={rect}>
      <svg viewBox="0 0 1000 1000" preserveAspectRatio="none" className="absolute inset-0 h-full w-full" aria-label="Shared stream annotations"
        style={{pointerEvents:drawing?'auto':'none',touchAction:'none',cursor:drawing?'crosshair':undefined}}
        onClick={event=>event.stopPropagation()} onMouseDown={event=>event.stopPropagation()} onMouseUp={event=>event.stopPropagation()}
        onPointerDown={event=>{event.preventDefault();event.stopPropagation();stroke.current=crypto.randomUUID();event.currentTarget.setPointerCapture(event.pointerId);
          send({type:'streamAnnotate',strokeId:stroke.current,point:drawPoint(event)});}}
        onPointerMove={event=>{event.stopPropagation();if(!stroke.current || Date.now()-lastDraw.current<40)return;lastDraw.current=Date.now();send({type:'streamAnnotate',strokeId:stroke.current,point:drawPoint(event)});}}
        onPointerUp={event=>{event.stopPropagation();stroke.current=null;}} onPointerCancel={()=>{stroke.current=null;}}>
        {state.strokes.map(line=><polyline key={line.id} points={line.points.map(p=>`${p.x*1000},${p.y*1000}`).join(' ')}
          fill="none" stroke={color(line.viewerId)} strokeWidth="3" vectorEffect="non-scaling-stroke" strokeLinecap="round" strokeLinejoin="round"/>)}
      </svg>
      {state.viewers.filter(viewer=>viewer.id!==state.selfId && viewer.point).map(viewer=>(
        <StreamParticipantCursor key={viewer.id} label={viewer.email ?? 'Local viewer'} color={color(viewer.id)}
          style={{transform:`translate(${viewer.point!.x*rect.width}px,${viewer.point!.y*rect.height}px)`}} />
      ))}
    </div>
  </>;
}

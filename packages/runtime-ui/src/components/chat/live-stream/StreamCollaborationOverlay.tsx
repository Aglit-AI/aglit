import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import type { StreamCollaborationState, StreamPoint } from '../../../../../desktop-app/shared/remote-media/streamCollaboration';
import type { RemoteDesktopInputControlUiState } from './remoteDesktopInputControl';
import { getContainedMediaContentRect } from './mediaContentRect';
import type { RemoteDesktopInputTransport } from './cloudflareRealtimeProtocol';

export function useStreamCollaboration(channel: RemoteDesktopInputTransport | null, connected: boolean,
  onControl: (state: RemoteDesktopInputControlUiState) => void) {
  const [state, setState] = useState<StreamCollaborationState | null>(null);
  useEffect(() => {
    setState(null);
    if (!channel || !connected || !('addEventListener' in channel)) return;
    const nativeChannel = channel as RTCDataChannel;
    const message = (event: MessageEvent) => {
      let next: StreamCollaborationState;
      try { next = JSON.parse(String(event.data)); } catch { return; }
      if (next?.type !== 'streamCollaboration' || !Array.isArray(next.viewers) || !Array.isArray(next.strokes)) return;
      setState(next);
      onControl({ connectedEmails: [...new Set(next.viewers.map(viewer => viewer.email).filter((email): email is string => Boolean(email)))],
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
  return { state, send };
}

const color = (id: string) => `hsl(${Array.from(id).reduce((n, c) => (n * 31 + c.charCodeAt(0)) % 360, 0)} 75% 48%)`;
export function StreamCollaborationOverlay({state, send, surface, video}: {
  state: StreamCollaborationState | null; send(packet: Record<string, unknown>): void;
  surface: RefObject<HTMLDivElement | null>; video: RefObject<HTMLVideoElement | null>;
}) {
  const [drawing, setDrawing] = useState(false);
  const [rect, setRect] = useState({left:0,top:0,width:0,height:0});
  const stroke = useRef<string | null>(null);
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
  return <>
    <div className="absolute right-3 bottom-3 z-[85] flex max-w-[calc(100%-24px)] flex-wrap gap-1 rounded-xl border border-white/20 bg-slate-950/90 p-1 text-xs text-white shadow-lg"
      onKeyDown={event=>event.stopPropagation()} onPointerDown={event=>event.stopPropagation()} onPointerMove={event=>event.stopPropagation()} onMouseDown={event=>event.stopPropagation()} onClick={event=>event.stopPropagation()}>
      <span className="px-2 py-2" aria-label={`${state.viewers.length} viewers`}>{state.viewers.length} viewing</span>
      {state.ownerId !== state.selfId && <button type="button" className="rounded-lg bg-indigo-600 px-3 py-2" onClick={()=>send({type:'takeControl'})}>Take control</button>}
      <button type="button" aria-pressed={drawing} className={`rounded-lg px-3 py-2 ${drawing?'bg-indigo-600':'hover:bg-white/10'}`}
        onClick={()=>{setDrawing(value=>!value);stroke.current=null;}}>Annotate</button>
      <button type="button" className="rounded-lg px-3 py-2 hover:bg-white/10" onClick={()=>send({type:'streamClear'})}>Clear mine</button>
    </div>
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
      {state.viewers.filter(viewer=>viewer.id!==state.selfId && viewer.point).map(viewer=><div key={viewer.id} className="absolute left-0 top-0"
        style={{transform:`translate(${viewer.point!.x*rect.width}px,${viewer.point!.y*rect.height}px)`,color:color(viewer.id)}}>
        <svg width="18" height="22" viewBox="0 0 18 22"><path d="M1 1 L16 14 L9 15 L6 21 Z" fill="currentColor" stroke="white" strokeWidth="1.5"/></svg>
        <span className="absolute left-3 top-5 max-w-[240px] truncate rounded px-2 py-1 text-[11px] font-medium text-white shadow" style={{background:color(viewer.id)}}>{viewer.email ?? 'Local viewer'}</span>
      </div>)}
    </div>
  </>;
}

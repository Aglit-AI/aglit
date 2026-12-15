import { useEffect, useRef } from 'react';

const AMBIENT_WIDTH = 160;
/** Share of the frame, measured from each edge, that is stretched into the space beside it. */
const EDGE_SAMPLE = 0.012;
const EDGE_FRINGE = 3;
/** Longest distance from the frame, in CSS pixels, over which the extended edges fade to the page colour. */
const FADE_DISTANCE = 220;
/**
 * Smoothstep from the frame (fully its edge colour) to the page colour: it leaves the
 * frame and arrives at the page without a visible start or end line.
 */
const FADE_STOPS = [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1].map(t => [t, t * t * (3 - 2 * t)] as const);

/**
 * Fills the letterbox space around a contained stream by extending the stream's own
 * edge pixels outwards (softened with a blur) and fading them into the surrounding
 * light or dark background, so the frame runs into its surroundings instead of sitting
 * in a flat band. Sample once per stream or geometry change. Copying a live
 * video into even a small canvas repeatedly forces frame conversion and paint.
 */
export function StreamAmbientBackdrop({ video, source }: {
  video: HTMLVideoElement | null;
  source: MediaStream | null;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  useEffect(() => {
    const canvas = canvasRef.current;
    const host = canvas?.parentElement;
    const context = canvas?.getContext('2d');
    if (!canvas || !host || !context) return undefined;
    delete canvas.dataset.ready;
    const surface = host.querySelector<HTMLElement>('[data-testid="webrtc-live-stream-surface"]');
    if (!video || !source || !surface) return;
    const draw = () => {
      if (document.visibilityState === 'hidden') return;
      if (video.srcObject !== source || video.readyState < 2 || video.videoWidth <= 2 || !video.videoHeight) return;
      const area = canvas.getBoundingClientRect();
      const frame = surface.getBoundingClientRect();
      const visible = host.getBoundingClientRect();
      if (area.width < 1 || area.height < 1 || frame.width < 1 || frame.height < 1) return;
      const scale = AMBIENT_WIDTH / area.width;
      const height = Math.max(1, Math.round(area.height * scale));
      if (canvas.width !== AMBIENT_WIDTH || canvas.height !== height) {
        canvas.width = AMBIENT_WIDTH;
        canvas.height = height;
      }
      // The frame's rectangle in canvas pixels.
      // Whole canvas pixels, so no strip ends on a half-covered (see-through) row or column.
      const x = Math.round((frame.left - area.left) * scale);
      const y = Math.round((frame.top - area.top) * scale);
      const w = Math.max(1, Math.round((frame.right - area.left) * scale) - x);
      const h = Math.max(1, Math.round((frame.bottom - area.top) * scale) - y);
      const vw = video.videoWidth;
      const vh = video.videoHeight;
      const ex = Math.max(1, Math.round(vw * EDGE_SAMPLE));
      const ey = Math.max(1, Math.round(vh * EDGE_SAMPLE));
      // Skip the outermost pixels: encoders often leave a bright or dark fringe there.
      const fx = Math.min(EDGE_FRINGE, Math.max(0, vw - ex - 1));
      const fy = Math.min(EDGE_FRINGE, Math.max(0, vh - ey - 1));
      try {
        // An opaque base first, so the page behind can never show through a seam.
        context.drawImage(video, 0, 0, canvas.width, canvas.height);
        // Left and right edge columns run to the sides across the full height…
        if (x > 0) context.drawImage(video, fx, 0, ex, vh, 0, 0, x + 2, canvas.height);
        if (x + w < canvas.width) context.drawImage(video, vw - ex - fx, 0, ex, vh, x + w - 2, 0, canvas.width - (x + w) + 2, canvas.height);
        // …then the top and bottom edge rows run up and down over the frame's width.
        if (y > 0) context.drawImage(video, 0, fy, vw, ey, x, 0, w, y + 2);
        if (y + h < canvas.height) context.drawImage(video, 0, vh - ey - fy, vw, ey, x, y + h - 2, w, canvas.height - (y + h) + 2);
        // Away from the frame the extension fades into the background of the current theme.
        const rgb = getComputedStyle(host).backgroundColor.match(/[\d.]+/g)?.slice(0, 3).join(', ');
        if (rgb) {
          // Each side fades over the space it can actually be seen in (the canvas bleeds past
          // the viewport for the blur), so a narrow band (the padding above and below the
          // frame) still reaches the page colour at its edge instead of stopping as a stripe.
          const reach = (space: number) => Math.max(1, Math.min(FADE_DISTANCE * scale, space));
          const left = reach((frame.left - visible.left) * scale);
          const right = reach((visible.right - frame.right) * scale);
          const top = reach((frame.top - visible.top) * scale);
          const bottom = reach((visible.bottom - frame.bottom) * scale);
          const fade = (x0: number, y0: number, x1: number, y1: number, rx: number, ry: number, rw: number, rh: number) => {
            if (rw <= 0 || rh <= 0) return;
            const gradient = context.createLinearGradient(x0, y0, x1, y1);
            for (const [at, alpha] of FADE_STOPS) gradient.addColorStop(at, `rgba(${rgb}, ${alpha.toFixed(3)})`);
            context.fillStyle = gradient;
            context.fillRect(rx, ry, rw, rh);
          };
          fade(x, 0, x - left, 0, 0, 0, x, canvas.height);
          fade(x + w, 0, x + w + right, 0, x + w, 0, canvas.width - (x + w), canvas.height);
          fade(0, y, 0, y - top, 0, 0, canvas.width, y);
          fade(0, y + h, 0, y + h + bottom, 0, y + h, canvas.width, canvas.height - (y + h));
        }
        context.drawImage(video, x, y, w, h);
        canvas.dataset.ready = 'true';
      } catch {
        // A frame that cannot be drawn yet is skipped; the next media or geometry event retries.
      }
    };
    let frameId = 0;
    const schedule = () => {
      if (document.hidden || frameId) return;
      frameId = window.requestAnimationFrame(() => {
        frameId = 0;
        draw();
      });
    };
    const onTransition = (event: TransitionEvent) => {
      if (event.target === surface && event.propertyName === 'transform') schedule();
    };
    const resize = new ResizeObserver(schedule);
    resize.observe(host);
    resize.observe(surface);
    video.addEventListener('playing', schedule);
    video.addEventListener('resize', schedule);
    document.addEventListener('visibilitychange', schedule);
    surface.addEventListener('transitionend', onTransition);
    schedule();
    return () => {
      resize.disconnect();
      window.cancelAnimationFrame(frameId);
      video.removeEventListener('playing', schedule);
      video.removeEventListener('resize', schedule);
      document.removeEventListener('visibilitychange', schedule);
      surface.removeEventListener('transitionend', onTransition);
    };
  }, [video, source]);
  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      data-testid="stream-ambient-backdrop"
      className="aglit-stream-ambient-backdrop pointer-events-none absolute z-0"
    />
  );
}

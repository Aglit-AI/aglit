import { useEffect, useRef } from 'react';

/** Extend the decoded picture's edges into letterboxing without another video decoder. */
export function StreamEdgeBackdrop({ video, sourceKey }: {
  video: HTMLVideoElement | null;
  sourceKey: string | null;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const context = canvas?.getContext('2d');
    if (!canvas || !context || !video) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce), (prefers-reduced-transparency: reduce)').matches) return;
    const draw = () => {
      if (document.hidden || !canvas.getBoundingClientRect().width) return;
      context.clearRect(0, 0, canvas.width, canvas.height);
      if (video.readyState < 2 || !video.videoWidth || !video.videoHeight) return;
      const bounds = canvas.getBoundingClientRect();
      // Decorative color only: a tiny, once-per-second copy, never exported or read back.
      // Fit within the tiny buffer while preserving even tall phone viewports.
      const bufferScale = Math.min(96 / bounds.width, 192 / bounds.height);
      canvas.width = Math.max(1, Math.round(bounds.width * bufferScale));
      canvas.height = Math.max(1, Math.round(bounds.height * bufferScale));
      const width = canvas.width;
      const height = canvas.height;
      const scale = Math.min(width / video.videoWidth, height / video.videoHeight);
      const pictureWidth = video.videoWidth * scale;
      const pictureHeight = video.videoHeight * scale;
      const x = (width - pictureWidth) / 2;
      const y = (height - pictureHeight) / 2;
      try {
        context.drawImage(video, x, y, pictureWidth, pictureHeight);
        // Stretch narrow edge strips outward, preserving the colors along each side.
        if (x > 0) {
          context.drawImage(video, 0, 0, 1, video.videoHeight, 0, y, x, pictureHeight);
          context.drawImage(video, video.videoWidth - 1, 0, 1, video.videoHeight,
            x + pictureWidth, y, x, pictureHeight);
        }
        if (y > 0) {
          context.drawImage(video, 0, 0, video.videoWidth, 1, x, 0, pictureWidth, y);
          context.drawImage(video, 0, video.videoHeight - 1, video.videoWidth, 1,
            x, y + pictureHeight, pictureWidth, y);
        }
        // Fade from the picture boundary to black at the outside of the viewport.
        const fade = (x0: number, y0: number, x1: number, y1: number) => {
          const gradient = context.createLinearGradient(x0, y0, x1, y1);
          gradient.addColorStop(0, '#000');
          gradient.addColorStop(1, 'transparent');
          context.fillStyle = gradient;
          context.fillRect(0, 0, width, height);
        };
        if (x > 0) {
          fade(0, 0, x, 0);
          fade(width, 0, width - x, 0);
        }
        if (y > 0) {
          fade(0, 0, 0, y);
          fade(0, height, 0, height - y);
        }
      } catch {
        // A frame can become unavailable while a device reconnects.
        context.clearRect(0, 0, width, height);
      }
    };
    draw();
    const timer = window.setInterval(draw, 1000);
    video.addEventListener('loadeddata', draw);
    document.addEventListener('visibilitychange', draw);
    return () => {
      window.clearInterval(timer);
      video.removeEventListener('loadeddata', draw);
      document.removeEventListener('visibilitychange', draw);
      context.clearRect(0, 0, canvas.width, canvas.height);
    };
  }, [video, sourceKey]);

  return <canvas ref={canvasRef} aria-hidden="true" className="aglit-stream-edge-backdrop" />;
}

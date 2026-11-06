import { useCallback, useEffect, useRef, useState } from 'react';
import { SecureImage } from '../../shared/SecureMedia';
import type { AvatarAsset, AvatarSpeech } from './avatarPresentation';
export function ImageAvatar({ asset, speech, reducedMotion }: { asset: AvatarAsset; speech: AvatarSpeech; reducedMotion: boolean }) {
  const host = useRef<HTMLDivElement>(null);
  const poster = useRef<HTMLCanvasElement>(null);
  const loadedImage = useRef<HTMLImageElement | null>(null);
  const drawPoster = useCallback(() => {
    const canvas = poster.current, image = loadedImage.current; if (!canvas || !image?.naturalWidth || !image.naturalHeight) return;
    const scale = Math.min(1, 1024 / Math.max(image.naturalWidth, image.naturalHeight));
    canvas.width = Math.round(image.naturalWidth * scale); canvas.height = Math.round(image.naturalHeight * scale);
    canvas.getContext('2d')?.drawImage(image, 0, 0, canvas.width, canvas.height);
  }, []);
  const [failed, setFailed] = useState(false);
  const [ratio, setRatio] = useState(5 / 6);
  const [bounds, setBounds] = useState({ width: 0, height: 0 });
  const source = speech.speaking && asset.talkingUrl ? asset.talkingUrl : asset.url;
  useEffect(() => { setFailed(false); loadedImage.current = null; }, [source]);
  useEffect(() => { if (reducedMotion) drawPoster(); }, [reducedMotion, drawPoster]);
  useEffect(() => {
    const target = host.current; if (!target) return;
    const measure = () => setBounds({ width: target.clientWidth, height: target.clientHeight });
    const observer = new ResizeObserver(measure); observer.observe(target); measure();
    return () => observer.disconnect();
  }, []);
  const width = Math.min(bounds.width, bounds.height * ratio);
  return <div ref={host} className="storybook-image-avatar">
    {failed ? <p role="alert">The avatar image could not load. Choose another file.</p> : <div className="storybook-image-frame" style={{ width, height: width / ratio, transform: reducedMotion ? undefined : `translateY(${-speech.mouth * 2}px)` }}>
      <SecureImage key={source} src={source} alt={asset.name} onError={() => setFailed(true)} style={{ visibility: reducedMotion ? 'hidden' : undefined }} onLoad={event => { const image = event.currentTarget; loadedImage.current = image; drawPoster(); if (image.naturalWidth && image.naturalHeight) setRatio(image.naturalWidth / image.naturalHeight); }} />
      {reducedMotion && <canvas ref={poster} className="storybook-static-frame" aria-hidden="true"/>}
      {!asset.talkingUrl && asset.mouth && <span aria-hidden="true" className="storybook-mouth" style={{ left: `${asset.mouth.x}%`, top: `${asset.mouth.y}%`, width: `${asset.mouth.width}%`, height: `${asset.mouth.height * speech.mouth}%`, opacity: speech.mouth > .05 ? 1 : 0 }} />}
    </div>}
  </div>;
}

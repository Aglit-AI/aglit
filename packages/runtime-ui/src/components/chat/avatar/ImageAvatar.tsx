import { useCallback, useEffect, useRef, useState } from 'react';
import { SecureImage } from '../../shared/SecureMedia';
import type { AvatarAsset, AvatarSpeech } from './avatarPresentation';

export function ImageAvatar({ asset, speech, reducedMotion }: { asset: AvatarAsset; speech: AvatarSpeech; reducedMotion: boolean }) {
  const host = useRef<HTMLDivElement>(null);
  const poster = useRef<HTMLCanvasElement>(null);
  const loadedImage = useRef<HTMLImageElement | null>(null);
  const images = useRef(new Map<string, HTMLImageElement>());
  const source = speech.speaking && asset.talkingUrl ? asset.talkingUrl : asset.url;
  const requested = useRef(source); requested.current = source;
  const [displayedSource, setDisplayedSource] = useState(source);
  const [failed, setFailed] = useState<string | null>(null);
  const [ratio, setRatio] = useState(5 / 6);
  const [bounds, setBounds] = useState({ width: 0, height: 0 });
  const drawPoster = useCallback(() => {
    const canvas = poster.current, image = loadedImage.current;
    if (!canvas || !image?.naturalWidth || !image.naturalHeight) return;
    const scale = Math.min(1, 1024 / Math.max(image.naturalWidth, image.naturalHeight));
    canvas.width = Math.round(image.naturalWidth * scale); canvas.height = Math.round(image.naturalHeight * scale);
    canvas.getContext('2d')?.drawImage(image, 0, 0, canvas.width, canvas.height);
  }, []);
  const showLoaded = useCallback((url: string, image: HTMLImageElement) => {
    images.current.set(url, image);
    if (requested.current !== url || !image.naturalWidth || !image.naturalHeight) return;
    loadedImage.current = image;
    setRatio(image.naturalWidth / image.naturalHeight);
    setDisplayedSource(url);
    setFailed(null);
    drawPoster();
  }, [drawPoster]);
  useEffect(() => {
    setFailed(null);
    const image = images.current.get(source);
    if (image?.complete && image.naturalWidth) showLoaded(source, image);
  }, [source, showLoaded]);
  useEffect(() => { if (reducedMotion) drawPoster(); }, [reducedMotion, displayedSource, drawPoster]);
  useEffect(() => {
    const target = host.current; if (!target) return;
    const measure = () => setBounds({ width: target.clientWidth, height: target.clientHeight });
    const observer = new ResizeObserver(measure); observer.observe(target); measure();
    return () => observer.disconnect();
  }, []);
  // Keep expression GIFs mounted and decoded. Never clear the visible portrait
  // while its replacement passes through the authenticated asset loader.
  const sources = [...new Set([source, displayedSource, asset.talkingUrl,
    ...Object.values(asset.states ?? {}).map(state => state?.url)].filter((url): url is string => Boolean(url)))].sort();
  const width = Math.min(bounds.width, bounds.height * ratio);
  const mouth = displayedSource === source ? asset.mouth
    : Object.values(asset.states ?? {}).find(state => state?.url === displayedSource)?.mouth ?? asset.mouth;
  return <div ref={host} className="storybook-image-avatar">
    <div className="storybook-image-frame" style={{ width, height: width / ratio }}>
      {sources.map(url => <SecureImage key={url} src={url} alt={url === displayedSource ? asset.name : ''}
        aria-hidden={url !== displayedSource || undefined} loading="eager" decoding="sync"
        style={{ visibility: !reducedMotion && url === displayedSource ? 'visible' : 'hidden' }}
        onError={() => { if (requested.current === url) setFailed(url); }}
        onLoad={event => showLoaded(url, event.currentTarget)} />)}
      {reducedMotion && <canvas ref={poster} className="storybook-static-frame" aria-hidden="true"/>}
      {!asset.talkingUrl && mouth && <span aria-hidden="true" className="storybook-mouth" data-open={speech.mouth > .05 || undefined} style={{ left: `${mouth.x}%`, top: `${mouth.y}%`, width: `${mouth.width * (1 + speech.mouth * .12)}%`, height: `${mouth.height * speech.mouth}%`, opacity: speech.mouth > .05 ? 1 : 0 }} />}
    </div>
    {failed === source && <p role="alert">The avatar image could not load. Choose another file.</p>}
  </div>;
}

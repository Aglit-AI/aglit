import { useEffect, useRef, type PointerEvent, type ReactNode } from 'react';
import { HERO_PREVIEW, ProductPreview } from './HomeProductPreviews';
import './HomeHeroDepth.css';

// The real Console capture on one tilted surface: a single entrance sequence
// that settles, plus pointer-responsive depth.
export function HomeHeroDepth({ enabled = true, children }: { enabled?: boolean; children?: ReactNode }) {
  const stage = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!enabled || !stage.current) return;
    const observer = new IntersectionObserver(([entry]) => {
      stage.current?.closest('figure')?.classList.toggle('is-offscreen', !entry.isIntersecting);
    });
    observer.observe(stage.current);
    return () => observer.disconnect();
  }, [enabled]);
  const reset = () => {
    stage.current?.style.removeProperty('--hero-yaw');
    stage.current?.style.removeProperty('--hero-pitch');
  };
  const move = (event: PointerEvent<HTMLDivElement>) => {
    if (event.pointerType !== 'mouse' || !matchMedia('(hover: hover) and (prefers-reduced-motion: no-preference)').matches) return;
    const bounds = event.currentTarget.getBoundingClientRect();
    const x = (event.clientX - bounds.left) / bounds.width - .5;
    const y = (event.clientY - bounds.top) / bounds.height - .5;
    event.currentTarget.style.setProperty('--hero-yaw', `${-18 + x * 10}deg`);
    event.currentTarget.style.setProperty('--hero-pitch', `${8 + y * -6}deg`);
  };
  if (!enabled) return children ?? <ProductPreview image={HERO_PREVIEW} priority />;
  return (
    <figure className="home-product-preview home-hero-depth">
      <div className="home-hero-depth-stage" ref={stage}
        onPointerMove={move} onPointerLeave={reset} onBlur={reset}>
        <div className="home-hero-depth-camera"><div className="home-hero-depth-surface">
          {children ?? (
            <img className="home-hero-depth-base" src={HERO_PREVIEW.src} alt={HERO_PREVIEW.alt}
              width={HERO_PREVIEW.width} height={HERO_PREVIEW.height} fetchPriority="high" decoding="async" />
          )}
        </div></div>
      </div>
    </figure>
  );
}

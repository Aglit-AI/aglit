import { useEffect, useRef } from 'react';
import './HomeSectionDepth.css';

// Observe the visual surfaces, keeping the editorial text stationary and readable.
export function HomeSectionDepth() {
  const marker = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const page = marker.current?.closest('.home-page');
    if (!page) return;
    const surfaces = page.querySelectorAll<HTMLElement>([
      '.home-product-preview:not(.home-hero-depth)',
      '.home-manifesto-steps article', '.home-proof-clock',
      '.home-platforms-deck', '.home-system-map-visual',
      '.home-pipeline-example', '.home-team-guide',
    ].join(','));
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        entry.target.classList.add('home-depth-arrived');
        observer.unobserve(entry.target);
      }
    }, { threshold: .18 });
    surfaces.forEach((surface, index) => {
      surface.classList.add('home-depth-scene');
      surface.style.setProperty('--depth-direction', index % 2 ? '1' : '-1');
      observer.observe(surface);
    });
    return () => {
      observer.disconnect();
      surfaces.forEach(surface => {
        surface.classList.remove('home-depth-scene', 'home-depth-arrived');
        surface.style.removeProperty('--depth-direction');
      });
    };
  }, []);
  return <span ref={marker} hidden />;
}

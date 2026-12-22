import { useEffect } from 'react';

/**
 * Marks a section, and every `data-arrives` part inside it, as `data-arrive="wait"` and then "in".
 * Parts already on screen are left alone, so nothing visible is ever hidden, and without
 * JavaScript or with reduced motion the page is simply complete. The waiting styles in
 * HomeLowerSections.css only fully hide decoration; text and controls stay readable.
 */
export function useHomeArrival(root: { readonly current: HTMLElement | null }) {
  useEffect(() => {
    const section = root.current;
    if (!section || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const parts = [section, ...Array.from(section.querySelectorAll<HTMLElement>('[data-arrives]'))];
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        const part = entry.target as HTMLElement;
        if (part.dataset.arrive === 'wait') {
          if (!entry.isIntersecting) continue;
          part.dataset.arrive = 'in';
          observer.unobserve(part);
        } else if (entry.isIntersecting || entry.boundingClientRect.top < window.innerHeight) {
          observer.unobserve(part);
        } else {
          part.dataset.arrive = 'wait';
        }
      }
    }, { rootMargin: '0px 0px -14% 0px' });
    parts.forEach(part => observer.observe(part));
    return () => {
      observer.disconnect();
      parts.forEach(part => { delete part.dataset.arrive; });
    };
  }, [root]);
}

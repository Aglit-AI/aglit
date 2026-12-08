import { lazy, Suspense, type ComponentProps, type ReactNode } from 'react';

const TerminalContent = lazy(() => import('./TerminalStreamView').then(module => ({ default: module.TerminalStreamView })));

// Terminal emulation and its styles are unnecessary until a terminal is visible.
// Keep the same component and callbacks behind this local loading boundary.
export function TerminalStreamView({
  loadingFallback,
  ...props
}: ComponentProps<typeof TerminalContent> & { loadingFallback?: ReactNode }) {
  return <Suspense fallback={loadingFallback ?? <div className={props.className} style={props.style} aria-busy="true" />}>
    <TerminalContent {...props} />
  </Suspense>;
}

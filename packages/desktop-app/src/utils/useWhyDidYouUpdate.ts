import { useEffect, useRef } from 'react';

const isDevelopment = import.meta.env.DEV;

function isRenderDebugEnabled(): boolean {
  if (!isDevelopment || typeof window === 'undefined') {
    return false;
  }

  try {
    return window.localStorage.getItem('aglit-debug-rerenders') === '1';
  } catch {
    return false;
  }
}

/**
 * Hook to debug why a component re-rendered
 * Logs which props changed between renders
 * Only runs when explicitly enabled in development mode
 */
export function useWhyDidYouUpdate(name: string, props: Record<string, any>) {
  if (!isRenderDebugEnabled()) return;

  const previousProps = useRef<Record<string, any>>(undefined);

  useEffect(() => {
    if (previousProps.current) {
      const allKeys = Object.keys({ ...previousProps.current, ...props });
      const changedProps: Record<string, { from: any; to: any }> = {};

      allKeys.forEach(key => {
        if (previousProps.current![key] !== props[key]) {
          changedProps[key] = {
            from: previousProps.current![key],
            to: props[key],
          };
        }
      });

      if (Object.keys(changedProps).length > 0) {
        console.log(`🔄 [${name}] Re-rendered due to:`, changedProps);
      }
    }

    previousProps.current = props;
  });
}

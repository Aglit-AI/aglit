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
export function useWhyDidYouUpdate<TProps extends Record<string, unknown>>(
  name: string,
  props: TProps
) {
  if (!isRenderDebugEnabled()) return;

  const previousProps = useRef<TProps | undefined>(undefined);

  useEffect(() => {
    const previous = previousProps.current;
    if (previous) {
      const allKeys = Object.keys({ ...previous, ...props }) as Array<keyof TProps>;
      const changedProps: Partial<Record<keyof TProps, { from: unknown; to: unknown }>> = {};

      allKeys.forEach(key => {
        if (previous[key] !== props[key]) {
          changedProps[key] = {
            from: previous[key],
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

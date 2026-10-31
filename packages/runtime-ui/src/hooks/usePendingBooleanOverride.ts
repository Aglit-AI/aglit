import { useEffect, useState } from 'react';

export function usePendingBooleanOverride(baseValue: boolean, pending: boolean) {
  const [overrideValue, setOverrideValue] = useState<boolean | null>(null);

  useEffect(() => {
    if (!pending) {
      setOverrideValue(null);
    }
  }, [baseValue, pending]);

  return [overrideValue ?? baseValue, setOverrideValue] as const;
}

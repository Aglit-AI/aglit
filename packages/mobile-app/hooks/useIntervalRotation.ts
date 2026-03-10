import { useEffect, useState } from 'react';

export function useIntervalRotation<T>(items: readonly T[], intervalMs = 3000): T | undefined {
  const [currentIndex, setCurrentIndex] = useState(0);

  useEffect(() => {
    if (!items || items.length === 0) {
      setCurrentIndex(0);
      return;
    }

    setCurrentIndex(previous => (previous >= items.length ? 0 : previous));
  }, [items.length]);

  useEffect(() => {
    if (!items || items.length <= 1) {
      return;
    }

    const intervalId = setInterval(() => {
      setCurrentIndex(previous => (previous + 1) % items.length);
    }, intervalMs);

    return () => clearInterval(intervalId);
  }, [items.length, intervalMs]);

  if (!items || items.length === 0) {
    return undefined;
  }

  return items[currentIndex];
}

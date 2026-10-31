import { useEffect, useState } from 'react';

/**
 * Hook that rotates through an array of items at a specified interval
 * @param items - Array of items to rotate through
 * @param intervalMs - Interval in milliseconds (default: 3000)
 * @returns Current item from the rotation
 */
export function useIntervalRotation<T>(items: T[], intervalMs: number = 3000): T | undefined {
  const [currentIndex, setCurrentIndex] = useState(0);

  useEffect(() => {
    // Don't rotate if there's only one or no items
    if (!items || items.length <= 1) {
      setCurrentIndex(previous => (previous === 0 ? previous : 0));
      return;
    }

    // Reset index if it's out of bounds (items array changed)
    if (currentIndex >= items.length) {
      setCurrentIndex(0);
      return; // Don't set up interval this render
    }

    const interval = setInterval(() => {
      setCurrentIndex(prev => {
        const nextIndex = (prev + 1) % items.length;
        return nextIndex;
      });
    }, intervalMs);

    return () => clearInterval(interval);
  }, [items.length, intervalMs]); // FIXED: Removed currentIndex and items from deps

  if (!items || items.length === 0) {
    return undefined;
  }

  return items[currentIndex];
}

/** Iterative equality for JSON-shaped store records, including dates and cyclic metadata. */
export const areStructurallyEqual = (left: unknown, right: unknown): boolean => {
  const pending: Array<[unknown, unknown]> = [[left, right]];
  const seen = new WeakMap<object, WeakSet<object>>();

  while (pending.length > 0) {
    const [currentLeft, currentRight] = pending.pop()!;
    if (Object.is(currentLeft, currentRight)) continue;
    if (
      !currentLeft ||
      !currentRight ||
      typeof currentLeft !== 'object' ||
      typeof currentRight !== 'object'
    ) {
      return false;
    }
    if (currentLeft instanceof Date || currentRight instanceof Date) {
      if (
        !(currentLeft instanceof Date) ||
        !(currentRight instanceof Date) ||
        currentLeft.getTime() !== currentRight.getTime()
      ) {
        return false;
      }
      continue;
    }

    let rightObjects = seen.get(currentLeft);
    if (rightObjects?.has(currentRight)) continue;
    if (!rightObjects) {
      rightObjects = new WeakSet<object>();
      seen.set(currentLeft, rightObjects);
    }
    rightObjects.add(currentRight);

    if (Array.isArray(currentLeft) !== Array.isArray(currentRight)) return false;
    const leftRecord = currentLeft as Record<string, unknown>;
    const rightRecord = currentRight as Record<string, unknown>;
    const leftKeys = Object.keys(leftRecord);
    const rightKeys = Object.keys(rightRecord);
    if (leftKeys.length !== rightKeys.length) return false;

    const rightKeySet = new Set(rightKeys);
    for (const key of leftKeys) {
      if (!rightKeySet.has(key)) return false;
      pending.push([leftRecord[key], rightRecord[key]]);
    }
  }

  return true;
};

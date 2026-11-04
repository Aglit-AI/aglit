export const mergeByIdentity = <T>(
  items: T[],
  identityFor: (item: T) => string,
  mergeDuplicate: (existing: T, incoming: T) => T
): T[] => {
  const merged: T[] = [];
  const indexes = new Map<string, number>();
  for (const item of items) {
    const identity = identityFor(item);
    const existingIndex = indexes.get(identity);
    if (existingIndex !== undefined) {
      merged[existingIndex] = mergeDuplicate(merged[existingIndex], item);
      continue;
    }
    indexes.set(identity, merged.length);
    merged.push(item);
  }
  return merged;
};

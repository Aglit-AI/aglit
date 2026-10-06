type Release = { id: string; appPath: string; promotedAt?: number; startedAt: number };

/** Retirement can remove process rows. It must never remove the identity of the promoted release. */
export function selectRuntimeRecoverySeed<T extends Release>(state: {
  activeGenerationId: string | null;
  generations: Record<string, T>;
  lastPromotedGeneration?: T;
}): T | null {
  const active = state.activeGenerationId ? state.generations[state.activeGenerationId] : null;
  if (active) return active;
  const candidates = [...Object.values(state.generations)];
  if (state.lastPromotedGeneration) candidates.push(state.lastPromotedGeneration);
  candidates.sort((a, b) =>
    (b.promotedAt ?? 0) - (a.promotedAt ?? 0) || b.startedAt - a.startedAt
  );
  return candidates[0] ?? null;
}

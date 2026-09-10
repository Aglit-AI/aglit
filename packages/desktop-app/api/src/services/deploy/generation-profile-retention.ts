/** Only supervisor-created, retired profile directories are disposable. */
export function isRetiredGenerationProfile(input: {
  name: string;
  modifiedAt: number;
  cutoff: number;
  retainedGenerationIds: ReadonlySet<string>;
}): boolean {
  return (
    /^(?:dev|gen|deploy)-[A-Za-z0-9._-]+$/.test(input.name) &&
    !input.retainedGenerationIds.has(input.name) &&
    Number.isFinite(input.modifiedAt) &&
    input.modifiedAt <= input.cutoff
  );
}

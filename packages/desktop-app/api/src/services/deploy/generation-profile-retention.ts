/** Only supervisor-created, retired profile directories are disposable. */
export function isRetiredGenerationProfile(input: {
  name: string;
  modifiedAt: number;
  cutoff: number;
  idleProbeCutoff?: number;
  retainedGenerationIds: ReadonlySet<string>;
}): boolean {
  return (
    /^(?:(?:dev|gen|deploy)-[A-Za-z0-9._-]+|idle-probe-recovery-[a-f0-9]{32})$/.test(input.name) &&
    !input.retainedGenerationIds.has(input.name) &&
    Number.isFinite(input.modifiedAt) &&
    input.modifiedAt <=
      (input.name.startsWith('idle-probe-recovery-')
        ? (input.idleProbeCutoff ?? input.cutoff)
        : input.cutoff)
  );
}

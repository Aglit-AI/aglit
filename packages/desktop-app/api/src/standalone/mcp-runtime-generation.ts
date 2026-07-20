export type RuntimeGenerationObservation = {
  activeGenerationId: string | null;
  changed: boolean;
  previousGenerationId: string | null;
};

export class McpRuntimeGenerationTracker {
  private activeGenerationId: string | null = null;

  observe(value: unknown): RuntimeGenerationObservation {
    const nextGenerationId =
      typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
    const previousGenerationId = this.activeGenerationId;
    const changed = Boolean(
      previousGenerationId && nextGenerationId && previousGenerationId !== nextGenerationId
    );

    if (nextGenerationId) this.activeGenerationId = nextGenerationId;
    return {
      activeGenerationId: this.activeGenerationId,
      changed,
      previousGenerationId,
    };
  }
}

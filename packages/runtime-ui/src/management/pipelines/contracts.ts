/** Closed page metadata; configured native pipelines supply their own steps. */
export type PipelinePageRoute = { name: string; description: string; packageName?: string; pipelineId?: string; path: string; aliases: string[] };

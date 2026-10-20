import type { components } from '@aglit-ai/types/generated/public-api-types';

export type PipelinePageRoute = { name: string; description: string; releasePackageName?: string; path: string; aliases: string[] };
export type PipelineCleanupCompleted = (job: components['schemas']['PipelineJob'], deviceId: string) => boolean;
export type PipelineIndependentNativeBuild = (candidate: Pick<components['schemas']['PipelineJob'], 'action' | 'deploymentTarget' | 'sha' | 'hostProducerRecipeId' | 'hostProducerAdmission' | 'deviceIds'>, prior: components['schemas']['PipelineJob']) => boolean;

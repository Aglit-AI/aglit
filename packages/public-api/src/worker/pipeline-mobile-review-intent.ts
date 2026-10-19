import type { components } from '@aglit-ai/types/generated/public-api-types';

type Production = Pick<components['schemas']['PipelinePolicy'],
  'deployEnabled' | 'autoDeployEnabled' | 'steps' | 'appStorePublication'>;
type SourceCommit = NonNullable<components['schemas']['PipelineSource']['commits']>[number];
type ReviewIntent = Pick<Extract<components['schemas']['PipelineCommand'], { action: 'resource-release' }>,
  'submitForReview' | 'automaticPublication'>;

export function parseAppStorePublication(value: unknown, flowId: unknown, channel: unknown):
  components['schemas']['PipelinePolicy']['appStorePublication'] {
  if (value === undefined) return undefined;
  if (flowId !== 'mobile' || channel !== 'production' ||
      (value !== 'manual' && value !== 'after-approval')) {
    throw Error('App Store publication choice requires mobile Production');
  }
  return value;
}

/** Review submission and post-approval publication are separate store actions. */
export function mobileReviewIntent(production: Production, commit?: SourceCommit): ReviewIntent {
  if (!production.deployEnabled || !production.autoDeployEnabled || production.steps.length ||
      commit?.iosReviewSubmission !== true) return {};
  if (production.appStorePublication === 'manual') return { submitForReview: true };
  // Existing policies retain their verified automatic-publication requirement.
  return commit.iosAutomaticPublication === true
    ? { submitForReview: true, automaticPublication: true } : {};
}

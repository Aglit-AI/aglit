export const DEFAULT_HOME_PERSONALIZATION_SCOPE_ID = 'home-default-aglit';
export const HOME_PERSONALIZATION_REFERENCE_SCOPE_PREFIX = 'home-reference-aglit-';

export const buildHomePersonalizationScopeId = (referenceId?: string | null): string => {
  const normalizedReferenceId =
    typeof referenceId === 'string' ? referenceId.trim().toLowerCase() : '';
  if (!normalizedReferenceId) {
    return DEFAULT_HOME_PERSONALIZATION_SCOPE_ID;
  }
  const safeReferenceId = normalizedReferenceId.replace(/[^a-z0-9._-]+/g, '-');
  return `${HOME_PERSONALIZATION_REFERENCE_SCOPE_PREFIX}${safeReferenceId}`;
};

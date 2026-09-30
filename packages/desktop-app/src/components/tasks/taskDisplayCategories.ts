// Platform catalog labels describe ownership/cadence, already shown by the
// canonical task ticket and Board column. Keep the stored categories intact.
const TEAM_LABELS = new Set(['aglit-squad', 'demo-team', 'support-squad']);
const CADENCE_LABELS = new Set(['manager-cadence', 'daily-standup', 'weekly-retro', 'Managed']);

export function getTaskDisplayCategories(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const categories = value.filter(
    (category): category is string => typeof category === 'string' && !!category.trim()
  );
  const isManagerCadence = categories.some(category => category === 'manager-cadence');
  return categories.filter(category =>
    !TEAM_LABELS.has(category) && !(isManagerCadence && CADENCE_LABELS.has(category))
  );
}
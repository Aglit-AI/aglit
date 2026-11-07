/** Employee identities are exact runtime identities, never package aliases. */
export const normalizePrimaryAssistantEmployeeId = (value: string | null | undefined): string | undefined => value?.trim() || undefined;

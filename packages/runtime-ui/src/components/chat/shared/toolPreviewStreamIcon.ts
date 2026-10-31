export const resolveToolPillStreamIcon = (
  stream: { appIcon?: string | null } | null,
  fallbackIcon: string | null
): string | null => stream?.appIcon?.trim() || fallbackIcon;

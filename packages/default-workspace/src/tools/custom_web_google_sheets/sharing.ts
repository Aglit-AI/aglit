export type SheetShareType = 'anyone' | 'user' | 'group' | 'domain';

export const resolveSheetShareType = (
  requestedType: unknown,
  emailAddress: string
): SheetShareType => {
  const normalized = typeof requestedType === 'string' ? requestedType.trim().toLowerCase() : '';
  if (!normalized) {
    if (emailAddress.trim()) return 'user';
    throw new Error('share_sheet requires an emailAddress or an explicit sharing type.');
  }
  if (
    normalized === 'user' ||
    normalized === 'group' ||
    normalized === 'domain' ||
    normalized === 'anyone'
  ) {
    return normalized;
  }
  throw new Error('share_sheet requires a valid sharing type.');
};

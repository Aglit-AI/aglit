/** Decimal strings preserve native 64-bit file IDs across JSON persistence. */
export type NativeUserFileIdentity = {
  dev: string | number;
  ino: string | number;
};

const exactIdentityPart = (value: unknown): string | null => {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value >= 0 ? String(value) : null;
  }
  return typeof value === 'string' && /^(0|[1-9]\d{0,19})$/.test(value) &&
    BigInt(value) <= 18446744073709551615n ? value : null;
};

export const isNativeUserFileIdentity = (value: unknown): value is NativeUserFileIdentity => {
  if (!value || typeof value !== 'object') return false;
  const identity = value as Record<string, unknown>;
  return exactIdentityPart(identity.dev) !== null && exactIdentityPart(identity.ino) !== null;
};

export const matchesNativeUserFileIdentity = (
  stat: { dev: bigint; ino: bigint },
  identity: NativeUserFileIdentity
): boolean =>
  exactIdentityPart(identity.dev) === stat.dev.toString() &&
  exactIdentityPart(identity.ino) === stat.ino.toString();

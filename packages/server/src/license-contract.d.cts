/** Verified license claims. v1 only turns off login reporting; v2 also carries team seats and features. */
export type VerifiedLicense =
  | { version: 1; expiresAt: number }
  | {
      version: 2;
      expiresAt: number;
      edition: 'ee';
      seats: number;
      features: Array<'teams' | 'sso' | 'scim' | 'audit' | 'policies' | 'pool' | 'billing'>;
    };

/** Throws `valid_enterprise_license_required` unless the envelope is signed, current and bound to this origin. */
export declare function verifyEnvelope(value: unknown, publicOrigin: unknown, now?: number): VerifiedLicense;

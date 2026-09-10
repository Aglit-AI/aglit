/** Reject development storage inside the packaged owner, including filesystem aliases. */
export declare function assertIsolatedDevUserDataPath(
  userDataPath: string,
  packagedUserDataPath: string
): void;

/** Session plumbing only; callers separately establish native launch custody. */
export function sessionCommandEnvironment(options: {
  environment: Readonly<Record<string, string | undefined>>;
  platform?: NodeJS.Platform;
}): Readonly<Record<string, string>>;

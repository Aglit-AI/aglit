/** Keep existing production sign-in and pairing records in place. Other API
 * origins use separate SecureStore/AsyncStorage keys, even in a QA shell. */
export function mobileStorageKey(name: string, apiBaseUrl: string, productionApiBaseUrl: string): string {
  const origin = new URL(apiBaseUrl).origin;
  if (origin === new URL(productionApiBaseUrl).origin) return name;
  // Origins are ASCII after URL normalization; hex is lossless and SecureStore-safe.
  const scope = Array.from(origin, char => char.charCodeAt(0).toString(16).padStart(2, '0')).join('');
  return `${name}_${scope}`;
}

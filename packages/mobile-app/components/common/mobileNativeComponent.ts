import { requireNativeComponent, type HostComponent } from 'react-native';

const cacheKey = Symbol.for('aglit.mobile.native-components');

/** Native view registrations outlive a module during Metro Fast Refresh. Cache
 * constructors in that same JS runtime; never retain account or view state. */
export function requireMobileNativeComponent<Props extends object>(name: string): HostComponent<Props> {
  const runtime = globalThis as unknown as Record<symbol, Map<string, unknown> | undefined>;
  const components = runtime[cacheKey] ?? (runtime[cacheKey] = new Map());
  let component = components.get(name);
  if (!component) {
    component = requireNativeComponent<Props>(name);
    components.set(name, component);
  }
  return component as HostComponent<Props>;
}

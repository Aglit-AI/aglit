import { assertSourceDevelopmentSdkOwner, isSourceDevelopmentSdkRuntime } from './source-development-sdk-operator';
import { mountCustomerModelCatalog, readCustomerModelCatalog } from './src/services/provider/customer-model-catalog';

let sourceCatalogMounted = false;
export function hasSourceDevelopmentModelCatalog(): boolean {
  if (!sourceCatalogMounted) return false;
  assertSourceDevelopmentSdkOwner();
  return true;
}

/** The genuine private source entry may use an operator-owned loopback model.
 * It has no account credentials, publication, remote enrollment, or preference fallback. */
export async function mountSourceDevelopmentModelCatalog(): Promise<void> {
  if (!isSourceDevelopmentSdkRuntime() || !process.env.AGLIT_LOCAL_MODEL_PROXY_BASE_URL) return;
  assertSourceDevelopmentSdkOwner();
  const lifetime = new AbortController();
  const unmount = mountCustomerModelCatalog({
    environment: () => ({
      AGLIT_LOCAL_MODEL_PROXY_BASE_URL: process.env.AGLIT_LOCAL_MODEL_PROXY_BASE_URL ?? '',
      AGLIT_PROXY_DUMMY_TOKEN: process.env.AGLIT_PROXY_DUMMY_TOKEN ?? '',
    }),
    signal: lifetime.signal,
    assertOwner: async () => assertSourceDevelopmentSdkOwner(),
  });
  const close = () => { sourceCatalogMounted = false; lifetime.abort(); unmount(); };
  try {
    // Normalization reads the admitted snapshot synchronously; never expose an empty one.
    await readCustomerModelCatalog();
    sourceCatalogMounted = true;
    process.once('SIGTERM', close);
    process.once('SIGINT', close);
  } catch (error) {
    close();
    throw error;
  }
}

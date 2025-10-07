type FetchFn = typeof globalThis.fetch;

const dynamicImport = new Function('specifier', 'return import(specifier);') as (specifier: string) => Promise<any>;

export async function getFetch(): Promise<FetchFn> {
  if (typeof globalThis.fetch === 'function') {
    return globalThis.fetch.bind(globalThis) as FetchFn;
  }

  const module = await dynamicImport('node-fetch');
  const fetchFn = (module.default ?? module) as FetchFn;
  return fetchFn;
}

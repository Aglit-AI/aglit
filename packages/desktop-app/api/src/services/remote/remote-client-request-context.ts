import { AsyncLocalStorage } from 'node:async_hooks';

/** Set only after the shared signed, encrypted session middleware has admitted a request. */
export const remoteClientRequestContext = new AsyncLocalStorage<string>();

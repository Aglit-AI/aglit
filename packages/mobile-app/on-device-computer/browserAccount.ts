import { createContext } from 'react';

/** Supplied only by the authenticated native app, never by browser content/tools. */
export const BrowserAccount = createContext<Readonly<{
  account: string;
  cookies: Record<string, string>;
}> | null>(null);

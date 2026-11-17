// Set only by the standalone server browser build. This selects the account
// bootstrap surface; all identity and device authorization still run normally.
declare const __AGLIT_STANDALONE_SERVER__: boolean | undefined;
export const isStandaloneServer = (): boolean =>
  typeof __AGLIT_STANDALONE_SERVER__ !== 'undefined' && __AGLIT_STANDALONE_SERVER__ === true;

/** just-bash's browser bundle imports zlib for optional commands we do not register. */
export const constants = {};
export function gunzipSync(): never { throw new Error('Native compression is unavailable on this phone'); }
export function gzipSync(): never { throw new Error('Native compression is unavailable on this phone'); }

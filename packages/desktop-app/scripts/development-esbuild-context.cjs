'use strict';

// Only the owned development builder opts in. Packaging retains cold builds.
const contexts = new Map();

async function build(esbuild, name, options) {
  if (process.env.NODE_ENV !== 'development' || process.env.AGLIT_DESKTOP_INCREMENTAL_BUILD !== '1')
    return esbuild.build(options);
  const signature = JSON.stringify(options, (_key, value) =>
    typeof value === 'function' ? value.toString() : value
  );
  let saved = contexts.get(name);
  if (saved && saved.signature !== signature)
    throw Error('Development compiler options changed; restart its owned builder');
  if (!saved) {
    saved = { signature, promise: esbuild.context(options) };
    contexts.set(name, saved);
    saved.promise.catch(() => {
      if (contexts.get(name) === saved) contexts.delete(name);
    });
  }
  return (await saved.promise).rebuild();
}

async function dispose() {
  const values = [...contexts.values()];
  contexts.clear();
  const settled = await Promise.allSettled(values.map(async value => {
    const context = await value.promise;
    await context.cancel();
    await context.dispose();
  }));
  if (settled.some(value => value.status === 'rejected'))
    throw Error('Development compiler context did not settle');
}

module.exports = { build, dispose };

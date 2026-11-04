// A failed import or Fast Refresh exception does not establish document death.
// Let the nearest error boundary show the failure; never destroy live work in
// response to a transient network error or a development module update.
export const recoverStartupRenderError = (_error: Error, _hot: boolean, _target: Window = window): boolean => false;

export const installStaleChunkRecovery = (target: Window = window): (() => void) => {
  const onPreloadError = (event: Event) => {
    event.preventDefault();
  };
  target.addEventListener('vite:preloadError', onPreloadError);
  return () => target.removeEventListener('vite:preloadError', onPreloadError);
};

// A failed import or Fast Refresh exception does not establish document death.
// Let the nearest error boundary show the failure; never destroy live work in
// response to a transient network error or a development module update.
export const recoverStartupRenderError = (_error: Error, _hot: boolean, _target: Window = window): boolean => false;

const missingModuleMessage =
  /failed to fetch dynamically imported module|error loading dynamically imported module|importing a module script failed|loading chunk [\w-]+ failed/i;

/** Give a failed module fetch one retry without navigating away from the current page. */
export async function retryTransientModuleLoad<T>(load: () => Promise<T>): Promise<T> {
  try {
    return await load();
  } catch (error) {
    if (
      !(error instanceof Error) ||
      (error.name !== 'ChunkLoadError' && !missingModuleMessage.test(error.message))
    ) {
      throw error;
    }
    await new Promise<void>(resolve => setTimeout(resolve, 500));
    return load();
  }
}

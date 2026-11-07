/** Publication and retirement are independent. A request, approval wait or
 * connection retains its selected implementation without blocking new calls. */
export interface HandlerGenerationLease<T> {
  readonly value: T;
  release(): void;
}

export function createHandlerGeneration<T>(initial: T, retire?: (value: T) => void) {
  type Generation = { value: T; references: number; retired: boolean; disposed: boolean };
  let current: Generation = { value: initial, references: 0, retired: false, disposed: false };
  const failures: Array<{ value: T; error: unknown }> = [];
  const collect = (generation: Generation) => {
    if (!generation.retired || generation.references || generation.disposed) return;
    generation.disposed = true;
    try { retire?.(generation.value); }
    catch (error) { failures.push({ value: generation.value, error }); }
  };
  return {
    takeRetirementFailures() { return failures.splice(0); },
    acquire(): HandlerGenerationLease<T> {
      const generation = current;
      generation.references++;
      let released = false;
      return { value: generation.value, release() {
        if (released) return;
        released = true;
        generation.references--;
        collect(generation);
      } };
    },
    /** Prepare/verify outside this operation; publication itself never waits. */
    activate(value: T): void {
      const previous = current;
      current = { value, references: 0, retired: false, disposed: false };
      previous.retired = true;
      // Cleanup failures cannot undo successful publication or disrupt callers.
      // Hosts own reporting/retry when supplying a retirement callback.
      collect(previous);
    },
  };
}

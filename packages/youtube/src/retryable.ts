/**
 * A rejected creation left cached would be reused forever, so one failed
 * startup (offline for a moment, say) would break the engine for the rest of
 * the run. Forget it on failure and let the next call try again.
 */
export function retryable<T>(promise: Promise<T>, forget: () => void): Promise<T> {
  return promise.catch((error: unknown) => {
    forget();
    throw error;
  });
}

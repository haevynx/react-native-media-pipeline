// Minimal React hooks stub for pure-Node Vitest suites in the monorepo
// where React is a peer dependency provided by the host React Native app.
export function useEffect(effect: () => undefined | (() => void)): void {
  const cleanup = effect();
  if (typeof cleanup === 'function') {
    cleanup();
  }
}

export function useCallback<T extends (...args: never[]) => unknown>(callback: T): T {
  return callback;
}

export function useMemo<T>(factory: () => T): T {
  return factory();
}

export function useSyncExternalStore<Snapshot>(
  _subscribe: (onStoreChange: () => void) => () => void,
  getSnapshot: () => Snapshot,
): Snapshot {
  return getSnapshot();
}

import { useSyncExternalStore } from 'react';

/** A choice of the customer that lives in this browser and updates every component that reads it. */
export function createSetting<T extends string>(key: string, values: readonly [T, ...T[]]) {
  const listeners = new Set<() => void>();
  let current = values[0];
  try {
    const saved = localStorage.getItem(key);
    current = values.find((value) => value === saved) ?? current;
  } catch {
    // Storage can be blocked inside a web view; the choice then lives until the app is closed.
  }
  const subscribe = (notify: () => void) => {
    listeners.add(notify);
    return () => listeners.delete(notify);
  };
  return {
    set(value: T): void {
      current = value;
      try {
        localStorage.setItem(key, value);
      } catch {
        // see above
      }
      listeners.forEach((notify) => notify());
    },
    use: (): T => useSyncExternalStore(subscribe, () => current),
  };
}

import { useSyncExternalStore } from 'react';

import type { PriceUnit } from './format';

const KEY = 'price-unit';
const listeners = new Set<() => void>();
let current: PriceUnit = 'stars';
try {
  if (localStorage.getItem(KEY) === 'usdt') current = 'usdt';
} catch {
  // Storage can be blocked inside a web view; the choice then lives until the app is closed.
}

export function setPriceUnit(unit: PriceUnit): void {
  current = unit;
  try {
    localStorage.setItem(KEY, unit);
  } catch {
    // see above
  }
  listeners.forEach((notify) => notify());
}

export function usePriceUnit(): PriceUnit {
  return useSyncExternalStore(
    (notify) => {
      listeners.add(notify);
      return () => listeners.delete(notify);
    },
    () => current,
  );
}

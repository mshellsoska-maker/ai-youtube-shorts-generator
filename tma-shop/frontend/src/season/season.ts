import { createSetting } from '../lib/setting';

/** The decorations go up on 1 December and come down after 14 January, by the customer's own calendar. */
export function newYearSeason(now = new Date()): { year: number; arrived: boolean } | null {
  const month = now.getMonth();
  if (month === 11) return { year: now.getFullYear() + 1, arrived: false };
  if (month === 0 && now.getDate() <= 14) return { year: now.getFullYear(), arrived: true };
  return null;
}

const decorations = createSetting('new-year', ['on', 'off']);
export const setDecorations = decorations.set;

/** The current holiday, or null out of season and when the customer switched the decorations off. */
export function useNewYear() {
  const on = decorations.use() === 'on';
  const season = newYearSeason();
  return on ? season : null;
}

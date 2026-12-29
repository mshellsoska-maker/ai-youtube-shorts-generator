import { createSetting } from '../lib/setting';

/** It snows from 1 December to 14 January, by the customer's own calendar. */
export function isSnowSeason(now = new Date()): boolean {
  const month = now.getMonth();
  return month === 11 || (month === 0 && now.getDate() <= 14);
}

const snow = createSetting('snow', ['on', 'off']);
export const setSnow = snow.set;

/** False out of season and when the customer switched the snow off. */
export function useSnow(): boolean {
  return snow.use() === 'on' && isSnowSeason();
}

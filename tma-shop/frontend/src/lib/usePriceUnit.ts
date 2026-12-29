import type { PriceUnit } from './format';
import { createSetting } from './setting';

const setting = createSetting<PriceUnit>('price-unit', ['stars', 'usdt']);

export const usePriceUnit = setting.use;
export const setPriceUnit = setting.set;

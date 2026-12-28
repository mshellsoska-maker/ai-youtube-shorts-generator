import type { PriceUnit } from '../lib/format';
import { setPriceUnit, usePriceUnit } from '../lib/usePriceUnit';
import { Segmented } from './ui';

export function PriceToggle() {
  return (
    <Segmented<PriceUnit>
      label="Валюта цен"
      value={usePriceUnit()}
      onChange={setPriceUnit}
      options={[
        { value: 'stars', label: 'Stars' },
        { value: 'usdt', label: 'USDT' },
      ]}
    />
  );
}

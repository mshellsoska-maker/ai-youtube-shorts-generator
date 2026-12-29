import { haptic } from '../lib/telegram';
import { setPriceUnit, usePriceUnit } from '../lib/usePriceUnit';
import { CoinIcon, StarIcon } from './Price';

/** One tap switches every price in the shop between Stars and USDT. */
export function PriceToggle() {
  const unit = usePriceUnit();
  return (
    <button
      type="button"
      role="switch"
      aria-checked={unit === 'usdt'}
      aria-label="Показывать цены в USDT"
      onClick={() => {
        haptic.select();
        setPriceUnit(unit === 'stars' ? 'usdt' : 'stars');
      }}
      className="press relative flex h-12 w-[88px] shrink-0 items-center rounded-full bg-s2 p-1"
    >
      <span
        aria-hidden
        className={`absolute size-10 rounded-full bg-ink transition-transform duration-300 ease-out ${unit === 'usdt' ? 'translate-x-10' : ''}`}
      />
      <span className="relative grid size-10 place-items-center">
        <StarIcon className="size-5" />
      </span>
      <span className="relative grid size-10 place-items-center">
        <CoinIcon asset="USDT" className="size-6" />
      </span>
    </button>
  );
}

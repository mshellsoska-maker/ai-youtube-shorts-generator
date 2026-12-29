import { LOGOS } from '../goods/logos';
import type { Price as PriceData } from '../lib/api';
import { amountIn, type Unit } from '../lib/format';

export function StarIcon({ className = 'size-[0.92em]' }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" role="img" aria-label="Stars" className={`inline-block shrink-0 ${className}`}>
      <path
        d="M12 2.9l2.75 5.72 6.25.86-4.55 4.37 1.12 6.25L12 17.1l-5.57 3 1.12-6.25L3 9.48l6.25-.86z"
        className="fill-star stroke-star"
        strokeWidth="2.6"
        strokeLinejoin="round"
      />
    </svg>
  );
}

const COINS = {
  USDT: { logo: 'tether', color: '#26a17b' },
  TON: { logo: 'ton', color: '#0098ea' },
  BTC: { logo: 'bitcoin', color: '#f7931a' },
} as const;

export function CoinIcon({ asset, className = 'size-5' }: { asset: string; className?: string }) {
  const coin = COINS[asset as keyof typeof COINS];
  if (!coin)
    return (
      <span aria-hidden className={`grid shrink-0 place-items-center rounded-full bg-s3 text-[10px] ${className}`}>
        {asset.charAt(0)}
      </span>
    );
  return (
    <svg viewBox="0 0 24 24" aria-hidden className={`shrink-0 ${className}`}>
      <circle cx="12" cy="12" r="11.5" fill="#fff" />
      <path d={LOGOS[coin.logo]} fill={coin.color} />
    </svg>
  );
}

export function Price({
  price,
  unit,
  from,
  compact,
}: {
  price: PriceData;
  unit: Unit;
  from?: boolean;
  /** Shows the coin in place of «USDT» where the word does not fit. */
  compact?: boolean;
}) {
  const text = amountIn(price, unit);
  const coin = compact && text.endsWith(' USDT');
  return (
    <span className="inline-flex items-center gap-[0.25em] whitespace-nowrap">
      {from && 'от '}
      {coin ? text.slice(0, -5) : text}
      {coin && (
        <>
          <span className="sr-only">USDT</span>
          <CoinIcon asset="USDT" className="size-[1.05em]" />
        </>
      )}
      {unit === 'stars' && <StarIcon />}
    </span>
  );
}

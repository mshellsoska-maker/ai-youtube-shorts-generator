import { Check } from 'lucide-react';

import { kindOf, type GoodInfo } from '../goods/Good';
import { splitFlag } from '../goods/flags';
import type { Price as PriceData, Variant } from '../lib/api';
import { plural } from '../lib/format';
import { haptic } from '../lib/telegram';
import { usePriceUnit } from '../lib/usePriceUnit';
import { Price } from './Price';

interface Props {
  good: GoodInfo;
  variants: Variant[];
  selected?: number;
  onSelect: (id: number) => void;
}

function perMonth(price: PriceData, months: number): PriceData {
  const share = (amount: string) => (Number(amount) / months).toFixed(2);
  return {
    ...price,
    amount: share(price.amount),
    rub: share(price.rub),
    stars: Math.round(price.stars / months),
    crypto: Object.fromEntries(Object.entries(price.crypto).map(([asset, amount]) => [asset, share(amount)])),
  };
}

export function Variants({ good, variants, selected, onSelect }: Props) {
  const unit = usePriceUnit();
  const kind = kindOf(good);
  const choose = (id: number) => {
    haptic.select();
    onSelect(id);
  };
  const look = (on: boolean) => `press disabled:opacity-40 ${on ? 'bg-ink text-black' : 'bg-s1 text-ink active:bg-s2'}`;

  if (kind === 'sim' || kind === 'card')
    return (
      <div className={`grid gap-2.5 ${kind === 'sim' ? 'grid-cols-2' : 'grid-cols-3'}`}>
        {variants.map((item) => {
          const on = item.id === selected;
          const { days } = item.attributes;
          return (
            <button
              key={item.id}
              type="button"
              aria-pressed={on}
              disabled={!item.in_stock}
              onClick={() => choose(item.id)}
              className={`rounded-[22px] p-4 text-left ${look(on)}`}
            >
              <span className="block text-[26px] leading-none font-bold tracking-[-0.03em]">{item.title}</span>
              {kind === 'sim' && (
                <span className={`block pt-1.5 text-[14px] leading-tight ${on ? 'text-black/60' : 'text-mute'}`}>
                  {days ? plural(days, 'день', 'дня', 'дней') : item.subtitle}
                </span>
              )}
              <span className={`block text-[15px] font-semibold ${kind === 'sim' ? 'pt-3.5' : 'pt-3'}`}>
                {item.in_stock ? <Price price={item.price} unit={unit} /> : 'Закончился'}
              </span>
            </button>
          );
        })}
      </div>
    );

  return (
    <div className="flex flex-col gap-2.5">
      {variants.map((item) => {
        const on = item.id === selected;
        const { flag, text } = splitFlag(item.title);
        const months = item.attributes.months ?? 1;
        return (
          <button
            key={item.id}
            type="button"
            aria-pressed={on}
            disabled={!item.in_stock}
            onClick={() => choose(item.id)}
            className={`flex min-h-[70px] items-center gap-3.5 rounded-[22px] py-3 pr-4.5 pl-4 text-left ${look(on)}`}
          >
            {flag ? (
              <img
                src={flag}
                alt=""
                className="h-[27px] w-9 shrink-0 rounded-[6px] object-cover outline outline-black/10"
              />
            ) : (
              <span
                aria-hidden
                className={`grid size-6 shrink-0 place-items-center rounded-full ${on ? 'bg-black text-ink' : 'border-2 border-white/20'}`}
              >
                {on && <Check className="size-4 animate-pop" strokeWidth={3.2} />}
              </span>
            )}
            <span className="min-w-0 flex-1">
              <span className="block text-[17px] leading-tight font-semibold tracking-[-0.01em]">{text}</span>
              <span className={`block pt-1 text-[14px] leading-tight ${on ? 'text-black/60' : 'text-mute'}`}>
                {!item.in_stock ? (
                  'Закончился'
                ) : months > 1 ? (
                  <>
                    <Price price={perMonth(item.price, months)} unit={unit} /> в месяц
                  </>
                ) : (
                  item.subtitle
                )}
              </span>
            </span>
            <span className="shrink-0 text-[16px] font-semibold">
              <Price price={item.price} unit={unit} />
            </span>
          </button>
        );
      })}
    </div>
  );
}

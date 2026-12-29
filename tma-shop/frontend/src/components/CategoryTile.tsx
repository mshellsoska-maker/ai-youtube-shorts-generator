import { Link } from 'react-router-dom';

import { Good } from '../goods/Good';
import type { Category, ProductSummary } from '../lib/api';
import { haptic } from '../lib/telegram';
import { useNewYear } from '../season/season';

/** Goods of every shape take about the same room in the tile. */
const WIDTH: Record<string, string> = { esim: 'w-[54px]', giftcards: 'w-[66px]', otp: 'w-[62px]' };
/** The first product stands in front, the next two look out from behind it. */
const FAN = ['z-10', 'order-first -mr-6 translate-y-1.5 -rotate-12', '-ml-6 translate-y-1.5 rotate-12'];

/** A category with its own first products as the picture: nothing to upload when the catalogue changes. */
export function CategoryTile({ category, products }: { category: Category; products: ProductSummary[] }) {
  const newYear = useNewYear();
  return (
    <Link
      to={`/category/${category.slug}`}
      viewTransition
      onClick={haptic.tap}
      className="press flex min-h-[164px] flex-col justify-between gap-4 overflow-hidden rounded-[24px] bg-s1 px-3.5 pt-3.5 last:odd:col-span-2 active:bg-s2"
    >
      <span>
        <span className="block text-[17px] leading-tight font-bold tracking-[-0.02em]">{category.title}</span>
        <span className="block pt-0.5 text-[14px] leading-tight text-mute">{category.subtitle}</span>
      </span>
      <span aria-hidden className="flex items-end justify-center pb-4.5">
        {products.slice(0, FAN.length).map((product, index) => (
          <span key={product.slug} className={`block shrink-0 ${WIDTH[category.slug] ?? 'w-[56px]'} ${FAN[index]}`}>
            <Good good={product} snow={newYear !== null} className="block w-full" />
          </span>
        ))}
      </span>
    </Link>
  );
}

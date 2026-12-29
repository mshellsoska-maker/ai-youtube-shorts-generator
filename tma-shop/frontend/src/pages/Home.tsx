import { useQuery } from '@tanstack/react-query';
import { ChevronRight } from 'lucide-react';
import { useDeferredValue, useState } from 'react';
import { Link } from 'react-router-dom';

import { GoodCard, GoodRow } from '../components/GoodCard';
import { OrderRow } from '../components/OrderRow';
import { PriceToggle } from '../components/PriceToggle';
import { SearchField } from '../components/SearchField';
import { LoadError, Notice, Section } from '../components/ui';
import { api, type Category, type Order, type ProductSummary } from '../lib/api';
import { LIVE } from '../lib/format';
import { haptic } from '../lib/telegram';
import { Garland } from '../season/Garland';
import { useNewYear } from '../season/season';

/** Each shape has its own natural size on the shelf; SIM cards are the hero of the shop. */
const WIDTH: Record<string, string> = {
  esim: 'w-[140px]',
  subscriptions: 'w-[104px]',
  giftcards: 'w-[212px]',
  otp: 'w-[116px]',
};

function Shelf({ category, products }: { category: Category; products: ProductSummary[] }) {
  return (
    <section>
      <Link
        to={`/category/${category.slug}`}
        viewTransition
        onClick={haptic.tap}
        className="press flex items-end justify-between gap-3"
      >
        <span className="min-w-0">
          <h2 className="text-[24px] leading-tight font-bold tracking-[-0.025em]">{category.title}</h2>
          <span className="block pt-0.5 text-[15px] leading-snug text-mute">{category.subtitle}</span>
        </span>
        <span className="flex h-9 shrink-0 items-center gap-0.5 rounded-full bg-s2 pr-2 pl-3.5 text-[14px] font-semibold">
          Все <ChevronRight aria-hidden className="size-4" strokeWidth={2.6} />
        </span>
      </Link>
      <div className="no-scrollbar -mx-4 flex snap-x snap-proximity scroll-px-4 items-start gap-3.5 overflow-x-auto px-4 pt-6 pb-1">
        {products.map((product) => (
          <GoodCard
            key={product.slug}
            product={product}
            className={`shrink-0 snap-start ${WIDTH[category.slug] ?? 'w-[104px]'}`}
          />
        ))}
      </div>
    </section>
  );
}

function ShelfSkeleton() {
  return (
    <div role="status" aria-label="Загрузка" className="flex animate-pulse flex-col gap-10">
      {[140, 104, 212].map((width) => (
        <div key={width}>
          <span className="block h-7 w-40 rounded-full bg-s1" />
          <span className="-mr-4 flex gap-3.5 overflow-hidden pt-6">
            {[0, 1, 2, 3].map((index) => (
              <span
                key={index}
                style={{ width, height: width === 212 ? 134 : width === 140 ? 187 : 104 }}
                className="shrink-0 rounded-[20px] bg-s1"
              />
            ))}
          </span>
        </div>
      ))}
    </div>
  );
}

export function HomePage() {
  const newYear = useNewYear();
  const [text, setText] = useState('');
  const query = useDeferredValue(text.trim());
  const categories = useQuery({ queryKey: ['categories'], queryFn: () => api<Category[]>('GET', '/categories') });
  const products = useQuery({
    queryKey: ['products', { query }],
    queryFn: () => api<ProductSummary[]>('GET', `/products?q=${encodeURIComponent(query)}`),
    placeholderData: (previous) => previous,
  });
  const orders = useQuery({
    queryKey: ['orders', 'recent'],
    queryFn: () => api<Order[]>('GET', '/orders?limit=5'),
    staleTime: 0,
  });
  const error = categories.error ?? products.error;
  if (error)
    return <LoadError error={error} retry={() => void Promise.all([categories.refetch(), products.refetch()])} />;

  const live = orders.data?.filter((order) => LIVE.includes(order.status)).slice(0, 2) ?? [];
  return (
    <>
      {newYear && !query && (
        <header className="-mb-2">
          <Garland />
          <p className="pt-3 text-center text-[17px] font-medium text-mute">
            {newYear.arrived ? 'С Новым годом!' : 'С наступающим!'}
          </p>
          <h1 className="text-center text-[84px] leading-[0.95] font-bold tracking-[-0.02em]">{newYear.year}</h1>
        </header>
      )}

      <div className="flex gap-2.5">
        <SearchField value={text} onChange={setText} label="Страна, сервис, игра" />
        <PriceToggle />
      </div>

      {!query && live.length > 0 && (
        <div className="-my-2 overflow-hidden rounded-[24px] bg-s1">
          {live.map((order) => (
            <OrderRow key={order.id} order={order} />
          ))}
        </div>
      )}

      {!products.data || !categories.data ? (
        <ShelfSkeleton />
      ) : products.data.length === 0 ? (
        <Notice
          title="Ничего не нашлось"
          text="Попробуйте название страны, сервиса или игры, например «Турция» или Steam."
        />
      ) : query ? (
        <Section>
          {products.data.map((product) => (
            <GoodRow key={product.slug} product={product} />
          ))}
        </Section>
      ) : (
        <div className="flex flex-col gap-11">
          {categories.data.map((category) => {
            const items = products.data.filter((product) => product.category === category.slug);
            return items.length > 0 && <Shelf key={category.slug} category={category} products={items} />;
          })}
        </div>
      )}
    </>
  );
}

import { useQuery } from '@tanstack/react-query';
import { useDeferredValue, useState } from 'react';

import { CategoryTile } from '../components/CategoryTile';
import { GoodRow } from '../components/GoodCard';
import { OrderRow } from '../components/OrderRow';
import { SearchField } from '../components/SearchField';
import { LoadError, Notice, Section } from '../components/ui';
import { api, type Category, type Order, type ProductSummary } from '../lib/api';
import { LIVE } from '../lib/format';
import { Garland } from '../season/Garland';
import { useNewYear } from '../season/season';

function TilesSkeleton() {
  return (
    <div role="status" aria-label="Загрузка" className="grid animate-pulse grid-cols-2 gap-3">
      {[0, 1, 2, 3].map((index) => (
        <span key={index} className="h-[164px] rounded-[24px] bg-s1" />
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
        <header className="-mb-3">
          <Garland />
          <p className="pt-1 text-center text-[16px] font-medium text-mute">
            {newYear.arrived ? 'С Новым годом!' : 'С наступающим!'}
          </p>
          <h1 className="text-center text-[64px] leading-[0.95] font-bold tracking-[-0.02em]">{newYear.year}</h1>
        </header>
      )}

      <div className="-mb-2 flex">
        <SearchField value={text} onChange={setText} label="Страна, сервис, игра" />
      </div>

      {!query && live.length > 0 && (
        <div className="-my-3 overflow-hidden rounded-[24px] bg-s1">
          {live.map((order) => (
            <OrderRow key={order.id} order={order} />
          ))}
        </div>
      )}

      {!products.data || !categories.data ? (
        <TilesSkeleton />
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
        <nav aria-label="Категории" className="grid grid-cols-2 gap-3">
          {categories.data.map((category) => {
            const items = products.data.filter((product) => product.category === category.slug);
            return items.length > 0 && <CategoryTile key={category.slug} category={category} products={items} />;
          })}
        </nav>
      )}
    </>
  );
}

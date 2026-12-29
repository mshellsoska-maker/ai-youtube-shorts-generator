import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useParams } from 'react-router-dom';

import { GoodCard } from '../components/GoodCard';
import { PriceToggle } from '../components/PriceToggle';
import { SearchField } from '../components/SearchField';
import { LoadError, Notice, PageTitle, Skeleton } from '../components/ui';
import { api, type Category, type ProductSummary } from '../lib/api';

const FILTER_FROM = 17; // a shorter list fits on one screen and needs no search field

export function CategoryPage() {
  const { slug = '' } = useParams();
  const client = useQueryClient();
  const [text, setText] = useState('');
  const categories = useQuery({ queryKey: ['categories'], queryFn: () => api<Category[]>('GET', '/categories') });
  const products = useQuery({
    queryKey: ['products', { category: slug }],
    queryFn: () => api<ProductSummary[]>('GET', `/products?category=${encodeURIComponent(slug)}`),
    // The main page has just loaded them all: show these at once while the fresh list is on its way.
    placeholderData: () =>
      client
        .getQueryData<ProductSummary[]>(['products', { query: '' }])
        ?.filter((product) => product.category === slug),
  });
  const category = categories.data?.find((item) => item.slug === slug);
  if (products.error) return <LoadError error={products.error} retry={() => void products.refetch()} />;

  const needle = text.trim().toLowerCase();
  const shown = products.data?.filter((product) => product.title.toLowerCase().includes(needle)) ?? [];
  const filterable = (products.data?.length ?? 0) >= FILTER_FROM;
  return (
    <>
      <div className="flex items-start justify-between gap-4 pt-2">
        <PageTitle note={category?.subtitle}>{category?.title ?? 'Каталог'}</PageTitle>
        {!filterable && <PriceToggle />}
      </div>
      {filterable && (
        <div className="flex gap-2.5">
          <SearchField value={text} onChange={setText} label="Найти" />
          <PriceToggle />
        </div>
      )}
      {products.isPending ? (
        <Skeleton rows={6} />
      ) : shown.length === 0 ? (
        <Notice
          title={needle ? 'Ничего не нашлось' : 'Пока пусто'}
          text={needle ? 'Попробуйте другое название.' : 'Скоро здесь появятся товары.'}
        />
      ) : (
        <div
          className={`grid gap-x-3 gap-y-6 ${slug === 'giftcards' ? 'grid-cols-[repeat(auto-fill,minmax(100px,1fr))]' : 'grid-cols-[repeat(auto-fill,minmax(72px,1fr))]'}`}
        >
          {shown.map((product) => (
            <GoodCard key={product.slug} product={product} />
          ))}
        </div>
      )}
    </>
  );
}

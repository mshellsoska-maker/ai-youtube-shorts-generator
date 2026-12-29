import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useParams } from 'react-router-dom';

import { GoodCard } from '../components/GoodCard';
import { PriceToggle } from '../components/PriceToggle';
import { SearchField } from '../components/SearchField';
import { LoadError, Notice, PageTitle, Skeleton } from '../components/ui';
import { api, type Category, type ProductSummary } from '../lib/api';

const FILTER_FROM = 13; // a shorter list fits on two screens and needs no search field

export function CategoryPage() {
  const { slug = '' } = useParams();
  const [text, setText] = useState('');
  const categories = useQuery({ queryKey: ['categories'], queryFn: () => api<Category[]>('GET', '/categories') });
  const products = useQuery({
    queryKey: ['products', { category: slug }],
    queryFn: () => api<ProductSummary[]>('GET', `/products?category=${encodeURIComponent(slug)}`),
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
        <div className={`grid gap-x-4 gap-y-8 pt-1 ${slug === 'giftcards' ? 'grid-cols-2' : 'grid-cols-3'}`}>
          {shown.map((product) => (
            <GoodCard key={product.slug} product={product} />
          ))}
        </div>
      )}
    </>
  );
}

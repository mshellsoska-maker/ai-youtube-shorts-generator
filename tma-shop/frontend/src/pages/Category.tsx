import { useQuery } from '@tanstack/react-query';
import { useParams } from 'react-router-dom';

import { PriceToggle } from '../components/PriceToggle';
import { ProductList } from '../components/ProductList';
import { LoadError, Notice, Skeleton } from '../components/ui';
import { api, type Category, type ProductSummary } from '../lib/api';

export function CategoryPage() {
  const { slug = '' } = useParams();
  const categories = useQuery({ queryKey: ['categories'], queryFn: () => api<Category[]>('GET', '/categories') });
  const products = useQuery({
    queryKey: ['products', { category: slug }],
    queryFn: () => api<ProductSummary[]>('GET', `/products?category=${encodeURIComponent(slug)}`),
  });
  const category = categories.data?.find((item) => item.slug === slug);
  if (products.error) return <LoadError error={products.error} retry={() => void products.refetch()} />;
  return (
    <>
      <header className="px-1">
        <h1 className="text-[28px] leading-tight font-bold">{category?.title ?? 'Каталог'}</h1>
        <p className="text-[16px] text-hint">{category?.subtitle}</p>
      </header>
      {products.isPending ? (
        <Skeleton rows={8} />
      ) : products.data.length === 0 ? (
        <Notice title="Пока пусто" text="Скоро здесь появятся товары." />
      ) : (
        <>
          <PriceToggle />
          <ProductList products={products.data} />
        </>
      )}
    </>
  );
}

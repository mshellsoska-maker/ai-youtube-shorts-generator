import { useQuery } from '@tanstack/react-query';
import { CreditCard, Gamepad2, MessageSquareText, Package, Plane, Search, X, type LucideIcon } from 'lucide-react';
import { useDeferredValue, useState } from 'react';
import { Link } from 'react-router-dom';

import { PriceToggle } from '../components/PriceToggle';
import { ProductList } from '../components/ProductList';
import { LoadError, Notice, Skeleton } from '../components/ui';
import { api, type Category, type ProductSummary } from '../lib/api';
import { haptic } from '../lib/telegram';

const LOOK: Record<string, { Icon: LucideIcon; color: string }> = {
  esim: { Icon: Plane, color: '#1f7ae0' },
  subscriptions: { Icon: CreditCard, color: '#7a4fd0' },
  giftcards: { Icon: Gamepad2, color: '#c8440f' },
  otp: { Icon: MessageSquareText, color: '#0b7f6c' },
};

export function HomePage() {
  const [text, setText] = useState('');
  const query = useDeferredValue(text.trim());
  const categories = useQuery({ queryKey: ['categories'], queryFn: () => api<Category[]>('GET', '/categories') });
  const products = useQuery({
    queryKey: ['products', { query }],
    queryFn: () => api<ProductSummary[]>('GET', `/products?q=${encodeURIComponent(query)}`),
    placeholderData: (previous) => previous,
  });
  const error = categories.error ?? products.error;
  if (error)
    return <LoadError error={error} retry={() => void Promise.all([categories.refetch(), products.refetch()])} />;

  return (
    <>
      <label className="flex min-h-12 items-center gap-2 rounded-xl bg-card px-3 focus-within:outline-2 focus-within:outline-accent">
        <Search aria-hidden className="size-5 shrink-0 text-hint" />
        <input
          type="search"
          enterKeyHint="search"
          maxLength={64}
          value={text}
          onChange={(event) => setText(event.target.value)}
          placeholder="Страна, сервис или игра"
          aria-label="Поиск по каталогу"
          className="min-w-0 flex-1 bg-transparent py-2 outline-none placeholder:text-hint [&::-webkit-search-cancel-button]:hidden"
        />
        {text && (
          <button
            type="button"
            aria-label="Очистить"
            onClick={() => setText('')}
            className="grid size-9 place-items-center text-hint"
          >
            <X className="size-5" />
          </button>
        )}
      </label>

      {!query && categories.data && (
        <div className="grid grid-cols-2 gap-3">
          {categories.data.map((category) => {
            const { Icon, color } = LOOK[category.slug] ?? { Icon: Package, color: '#4a5a6b' };
            return (
              <Link
                key={category.slug}
                to={`/category/${category.slug}`}
                onClick={haptic.tap}
                style={{ background: color }}
                className="relative flex h-32 flex-col justify-end overflow-hidden rounded-2xl p-3.5 text-white active:opacity-85"
              >
                <Icon aria-hidden strokeWidth={1.25} className="absolute -top-3 -right-4 size-24 opacity-35" />
                <span className="relative text-[18px] leading-tight font-semibold">{category.title}</span>
                <span className="relative pt-0.5 text-[14px] leading-tight">{category.subtitle}</span>
              </Link>
            );
          })}
        </div>
      )}

      {!products.data || !categories.data ? (
        <Skeleton rows={7} />
      ) : products.data.length === 0 ? (
        <Notice
          title="Ничего не нашлось"
          text="Попробуйте название страны, сервиса или игры, например «Турция» или Steam."
        />
      ) : (
        <>
          <PriceToggle />
          {categories.data.map((category) => {
            const items = products.data.filter((product) => product.category === category.slug);
            return items.length > 0 && <ProductList key={category.slug} title={category.title} products={items} />;
          })}
        </>
      )}
    </>
  );
}

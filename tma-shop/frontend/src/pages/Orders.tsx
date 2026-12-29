import { useInfiniteQuery } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';

import { OrderRow } from '../components/OrderRow';
import { Button, LoadError, Notice, PageTitle, Section, Skeleton } from '../components/ui';
import { Good } from '../goods/Good';
import { api, type Order } from '../lib/api';
import { LIVE } from '../lib/format';

const PAGE = 20;
const SAMPLES = [
  { slug: 'spotify', category: 'subscriptions', title: '', icon: '', color: '', turn: '-rotate-12 translate-x-5' },
  { slug: 'esim', category: 'esim', title: '', icon: '🇹🇷', color: '', turn: 'z-10 -translate-y-2' },
  { slug: 'otp-telegram', category: 'otp', title: '', icon: '', color: '', turn: 'rotate-12 -translate-x-4' },
];

export function OrdersPage() {
  const navigate = useNavigate();
  const query = useInfiniteQuery({
    queryKey: ['orders', 'all'],
    queryFn: ({ pageParam }) => api<Order[]>('GET', `/orders?limit=${PAGE}${pageParam ? `&before=${pageParam}` : ''}`),
    initialPageParam: 0,
    getNextPageParam: (page) => (page.length === PAGE ? page.at(-1)?.id : undefined),
    staleTime: 0,
  });
  if (query.error && !query.data) return <LoadError error={query.error} retry={() => void query.refetch()} />;
  if (query.isPending) return <Skeleton rows={6} />;
  const orders = query.data.pages.flat();
  if (orders.length === 0)
    return (
      <Notice
        art={
          <div aria-hidden className="flex items-center pb-8">
            {SAMPLES.map(({ turn, ...good }) => (
              <span key={good.slug} className={`block ${turn}`}>
                <Good good={good} className="h-[104px]" />
              </span>
            ))}
          </div>
        }
        title="Заказов пока нет"
        text="Здесь будут храниться ваши QR-коды, ключи и номера."
        action={<Button onClick={() => navigate('/', { viewTransition: true })}>Выбрать товар</Button>}
      />
    );
  const live = orders.filter((order) => LIVE.includes(order.status));
  const past = orders.filter((order) => !LIVE.includes(order.status));
  return (
    <>
      <div className="pt-2">
        <PageTitle>Заказы</PageTitle>
      </div>
      {live.length > 0 && (
        <Section title="Сейчас">
          {live.map((order) => (
            <OrderRow key={order.id} order={order} />
          ))}
        </Section>
      )}
      {past.length > 0 && (
        <Section title={live.length > 0 ? 'История' : undefined}>
          {past.map((order) => (
            <OrderRow key={order.id} order={order} />
          ))}
        </Section>
      )}
      {query.hasNextPage && (
        <Button variant="plain" onClick={() => void query.fetchNextPage()} busy={query.isFetchingNextPage}>
          Показать ещё
        </Button>
      )}
    </>
  );
}

import { useInfiniteQuery } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';

import { Button, LoadError, Notice, ProductIcon, Row, Section, Skeleton } from '../components/ui';
import { api, type Order } from '../lib/api';
import { money, STATUS } from '../lib/format';

const PAGE = 20;

export function OrdersPage() {
  const navigate = useNavigate();
  const query = useInfiniteQuery({
    queryKey: ['orders'],
    queryFn: ({ pageParam }) => api<Order[]>('GET', `/orders?limit=${PAGE}${pageParam ? `&before=${pageParam}` : ''}`),
    initialPageParam: 0,
    getNextPageParam: (page) => (page.length === PAGE ? page.at(-1)?.id : undefined),
    staleTime: 0,
  });
  if (query.error) return <LoadError error={query.error} retry={() => void query.refetch()} />;
  if (query.isPending) return <Skeleton rows={6} />;
  const orders = query.data.pages.flat();
  if (orders.length === 0)
    return (
      <Notice
        title="Заказов пока нет"
        text="Здесь будут храниться купленные коды, QR и номера."
        action={<Button onClick={() => navigate('/')}>Выбрать товар</Button>}
      />
    );
  return (
    <>
      <h1 className="px-1 text-[28px] leading-tight font-bold">Заказы</h1>
      <Section>
        {orders.map((order) => (
          <Row
            key={order.id}
            to={`/orders/${order.id}`}
            icon={<ProductIcon icon={order.icon} color={order.color} title={order.product_title} />}
            title={`${order.product_title}, ${order.variant_title}`}
            subtitle={<span className={STATUS[order.status].tone}>{STATUS[order.status].label}</span>}
            end={<span className="shrink-0 text-[15px]">{money(order.amount, order.currency)}</span>}
          />
        ))}
      </Section>
      {query.hasNextPage && (
        <Button variant="plain" onClick={() => void query.fetchNextPage()} busy={query.isFetchingNextPage}>
          Показать ещё
        </Button>
      )}
    </>
  );
}

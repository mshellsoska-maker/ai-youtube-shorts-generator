import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Check } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useNavigate, useParams } from 'react-router-dom';

import { Checkout } from '../components/Checkout';
import { Confetti } from '../components/Confetti';
import { Stage } from '../components/Stage';
import { Ticket } from '../components/Ticket';
import { Button, LoadError, Row, Section, Skeleton } from '../components/ui';
import { kindOf } from '../goods/Good';
import { splitFlag } from '../goods/flags';
import { api, type OrderDetail, type OrderStatus } from '../lib/api';
import { asGood, date, LIVE, money, STATUS } from '../lib/format';
import { haptic } from '../lib/telegram';

const INPUT_LABEL: Record<string, string> = { login: 'Логин', account: 'Аккаунт' };

function Steps({ order }: { order: OrderDetail }) {
  const manual = order.fulfillment_type === 'manual';
  const steps = [
    { title: 'Оплата получена', done: true },
    {
      title: manual ? 'Оператор выполняет заказ' : 'Получаем ваш товар',
      text: manual
        ? 'Обычно это 5–60 минут. Можно закрыть магазин: результат придёт сюда и в чат с ботом.'
        : 'Это займёт несколько секунд.',
      now: true,
    },
    { title: 'Готово' },
  ];
  return (
    <ol role="status" className="rounded-[28px] bg-s1 p-5">
      {steps.map((step, index) => (
        <li key={step.title} className="relative flex gap-4 pb-7 last:pb-0">
          {index < steps.length - 1 && (
            <span
              aria-hidden
              className={`absolute top-8 bottom-1 left-[13px] w-0.5 rounded-full ${step.done ? 'bg-ink' : 'bg-s3'}`}
            />
          )}
          <span
            aria-hidden
            className={`grid size-7 shrink-0 place-items-center rounded-full ${step.done ? 'bg-ink text-black' : step.now ? 'border-2 border-ink' : 'bg-s3'}`}
          >
            {step.done && <Check className="size-4" strokeWidth={3.2} />}
            {step.now && <span className="size-2.5 animate-pulse rounded-full bg-ink" />}
          </span>
          <span className="pt-0.5">
            <span
              className={`block text-[17px] leading-tight font-semibold ${step.done || step.now ? '' : 'text-mute'}`}
            >
              {step.title}
            </span>
            {step.text && <span className="block pt-1.5 text-[15px] leading-snug text-mute">{step.text}</span>}
          </span>
        </li>
      ))}
    </ol>
  );
}

function Done() {
  return (
    <p className="flex items-center justify-center gap-2 text-[17px] font-semibold text-ok">
      <svg aria-hidden viewBox="0 0 24 24" className="size-6 animate-pop">
        <circle cx="12" cy="12" r="12" fill="currentColor" />
        <path
          d="M6.8 12.4l3.6 3.6 6.8-7.4"
          pathLength={1}
          className="animate-draw fill-none stroke-black stroke-[2.6] [stroke-dasharray:1]"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
      Готово
    </p>
  );
}

const Message = ({ children }: { children: ReactNode }) => (
  <p className="rounded-[24px] bg-s1 p-5 text-[16px] leading-snug">{children}</p>
);

export function OrderPage() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: ['order', id],
    queryFn: () => api<OrderDetail>('GET', `/orders/${encodeURIComponent(id)}`),
    staleTime: 0,
    refetchInterval: ({ state: { data } }) => {
      if (!data || !LIVE.includes(data.status)) return false;
      // Instant goods arrive in a second or two, everything else takes minutes.
      return data.status !== 'pending_payment' && data.fulfillment_type === 'auto' ? 1200 : 3000;
    },
  });
  const order = query.data;

  const [justArrived, setJustArrived] = useState(false);
  const previous = useRef<OrderStatus>(undefined);
  useEffect(() => {
    if (previous.current && previous.current !== order?.status) {
      void queryClient.invalidateQueries({ queryKey: ['orders'] });
      window.scrollTo({ top: 0, behavior: 'smooth' });
      if (order?.status === 'completed') {
        haptic.success();
        setJustArrived(true);
      }
    }
    previous.current = order?.status;
  }, [order?.status, queryClient]);

  if (query.error && !order) return <LoadError error={query.error} retry={() => void query.refetch()} />;
  if (!order) return <Skeleton rows={4} />;

  const good = asGood(order);
  const kind = kindOf(good);
  const { text: variant } = splitFlag(order.variant_title);
  const inWork = order.status === 'paid' || order.status === 'processing';
  return (
    <>
      {justArrived && <Confetti />}
      <div>
        <Stage small good={good} label={kind === 'sim' || kind === 'card' ? order.variant_title : undefined} />
        <h1 className="pt-6 text-center text-[24px] leading-[1.12] font-bold tracking-[-0.025em] text-balance">
          {order.product_title}
        </h1>
        <p className="pt-1 text-center text-[16px] text-mute">{variant}</p>
        {order.status === 'completed' && (
          <div className="pt-4">
            <Done />
          </div>
        )}
      </div>

      {order.status === 'pending_payment' && <Checkout order={order} />}
      {inWork && !order.delivery && <Steps order={order} />}
      {order.delivery && order.status !== 'refunded' && <Ticket order={order} delivery={order.delivery} />}

      {order.status === 'cancelled' && (
        <Message>
          Заказ отменён, деньги не списаны. Если вы всё-таки успели заплатить, мы выполним его, как только придёт
          платёж.
        </Message>
      )}
      {order.status === 'refunded' && (
        <Message>
          {order.refunded_to === 'original'
            ? 'Stars вернулись на ваш счёт в Telegram.'
            : 'Деньги вернулись на баланс в профиле. Ими можно оплатить любой заказ.'}
        </Message>
      )}

      {order.status !== 'pending_payment' && (
        <Section title={`Заказ №${order.id}`}>
          <dl className="px-4 py-2 text-[16px]">
            {[
              ['Статус', STATUS[order.status].label],
              ['Сумма', money(order.amount, order.currency)],
              ['Создан', date(order.created_at)],
              ...Object.entries(order.input_data).map(([key, value]) => [INPUT_LABEL[key] ?? 'Данные', value]),
            ].map(([label, value]) => (
              <div key={label} className="flex justify-between gap-6 border-b border-line py-3 last:border-b-0">
                <dt className="shrink-0 text-mute">{label}</dt>
                <dd className="min-w-0 text-right font-medium [overflow-wrap:anywhere]">{value}</dd>
              </div>
            ))}
          </dl>
        </Section>
      )}
      {order.status === 'pending_payment' && Object.keys(order.input_data).length > 0 && (
        <Section>
          {Object.entries(order.input_data).map(([key, value]) => (
            <Row
              key={key}
              title={<span className="text-mute">{INPUT_LABEL[key] ?? 'Данные'}</span>}
              end={<span className="min-w-0 font-medium break-all">{value}</span>}
            />
          ))}
        </Section>
      )}

      {!LIVE.includes(order.status) && (
        <div className="flex gap-2.5">
          <Button variant="plain" onClick={() => navigate('/', { viewTransition: true })}>
            В магазин
          </Button>
          {order.product_slug && (
            <Button onClick={() => navigate(`/product/${order.product_slug}`, { viewTransition: true })}>
              {order.status === 'completed' ? 'Купить ещё' : 'Заказать снова'}
            </Button>
          )}
        </div>
      )}
    </>
  );
}

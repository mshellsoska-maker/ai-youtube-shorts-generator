import { useQuery } from '@tanstack/react-query';
import { LoaderCircle } from 'lucide-react';
import { QRCodeSVG } from 'qrcode.react';
import { useEffect, useRef } from 'react';
import { useNavigate, useParams } from 'react-router-dom';

import { Checkout } from '../components/Checkout';
import { Button, CopyRow, LoadError, ProductIcon, Row, Section, Skeleton } from '../components/ui';
import { api, type OrderDetail, type OrderStatus } from '../lib/api';
import { date, money, STATUS } from '../lib/format';
import { haptic, openExternal } from '../lib/telegram';

const IS_IOS = /iPhone|iPad/.test(navigator.userAgent);
const LIVE: OrderStatus[] = ['pending_payment', 'paid', 'processing'];

function Progress({ order }: { order: OrderDetail }) {
  const waitsForSms = order.status === 'processing' && order.delivery !== null;
  const text = waitsForSms
    ? 'Введите номер в сервисе и запросите код. SMS появится здесь.'
    : order.fulfillment_type === 'manual'
      ? 'Оператор выполняет заказ. Обычно это 5–60 минут, результат придёт сюда и в чат с ботом.'
      : 'Получаем ваш товар, это займёт несколько секунд.';
  return (
    <div role="status" className="flex items-center gap-3 rounded-2xl bg-card p-4">
      <LoaderCircle aria-hidden className="size-6 shrink-0 animate-spin text-accent" />
      <p className="text-[16px] leading-snug">{text}</p>
    </div>
  );
}

export function OrderPage() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const query = useQuery({
    queryKey: ['order', id],
    queryFn: () => api<OrderDetail>('GET', `/orders/${encodeURIComponent(id)}`),
    staleTime: 0,
    refetchInterval: ({ state }) => (state.data && LIVE.includes(state.data.status) ? 3000 : false),
  });
  const order = query.data;

  const previous = useRef<OrderStatus>(undefined);
  useEffect(() => {
    if (previous.current && previous.current !== order?.status && order?.status === 'completed') haptic.success();
    previous.current = order?.status;
  }, [order?.status]);

  if (query.error && !order) return <LoadError error={query.error} retry={() => void query.refetch()} />;
  if (!order) return <Skeleton rows={4} />;
  const { delivery } = order;

  return (
    <>
      <header className="flex items-center gap-4 px-1">
        <ProductIcon icon={order.icon} color={order.color} title={order.product_title} large />
        <div className="min-w-0">
          <h1 className="text-[24px] leading-tight font-bold">{order.product_title}</h1>
          <p className="text-[16px] text-hint">{order.variant_title}</p>
        </div>
      </header>

      {order.status === 'pending_payment' && <Checkout order={order} />}

      {(order.status === 'paid' || order.status === 'processing') && <Progress order={order} />}

      {delivery && order.status !== 'refunded' && (
        <Section title={order.status === 'completed' ? 'Ваш заказ' : 'Номер'}>
          {delivery.qr && (
            <div className="flex flex-col items-center gap-3 px-4 pt-5 pb-3">
              {/* Scanners need dark modules on a light field, whatever the theme is. */}
              <div className="rounded-2xl bg-white p-4">
                <QRCodeSVG value={delivery.qr} size={208} level="M" title="QR-код eSIM" />
              </div>
            </div>
          )}
          {delivery.fields.map((field) => (
            <CopyRow key={field.label} {...field} />
          ))}
          {delivery.note && (
            <p className="px-4 py-3 text-[16px] leading-relaxed whitespace-pre-line [overflow-wrap:anywhere]">
              {delivery.note}
            </p>
          )}
          {delivery.qr && IS_IOS && (
            <div className="p-4 pt-1">
              <Button
                variant="plain"
                onClick={() =>
                  openExternal(
                    `https://esimsetup.apple.com/esim_qrcode_provisioning?carddata=${encodeURIComponent(delivery.qr ?? '')}`,
                  )
                }
              >
                Установить на этот iPhone
              </Button>
            </div>
          )}
        </Section>
      )}

      {order.status === 'cancelled' && (
        <p className="rounded-2xl bg-card p-4 text-[16px] leading-snug">
          Заказ отменён, деньги не списаны. Если вы всё-таки успели заплатить, мы выполним его, как только придёт
          платёж.
        </p>
      )}
      {order.status === 'refunded' && (
        <p className="rounded-2xl bg-card p-4 text-[16px] leading-snug">
          {order.refunded_to === 'original'
            ? 'Stars вернулись на ваш счёт в Telegram.'
            : 'Деньги вернулись на баланс в профиле. Ими можно оплатить любой заказ.'}
        </p>
      )}

      <Section title={`Заказ №${order.id}`}>
        <Row
          title="Статус"
          end={<span className={`font-medium ${STATUS[order.status].tone}`}>{STATUS[order.status].label}</span>}
        />
        <Row title="Сумма" end={money(order.amount, order.currency)} />
        <Row title="Создан" end={<span className="text-hint">{date(order.created_at)}</span>} />
        {Object.entries(order.input_data).map(([key, value]) => (
          <Row
            key={key}
            title={key === 'login' ? 'Логин' : key === 'account' ? 'Аккаунт' : 'Данные'}
            end={<span className="min-w-0 break-all">{value}</span>}
          />
        ))}
      </Section>

      {!LIVE.includes(order.status) && (
        <Button variant="plain" onClick={() => navigate('/')}>
          Вернуться в магазин
        </Button>
      )}
    </>
  );
}

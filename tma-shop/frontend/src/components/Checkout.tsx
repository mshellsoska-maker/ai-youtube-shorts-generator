import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';

import { api, type Me, type OrderDetail, type PaymentMethod, type PayResult } from '../lib/api';
import { integer, money, priceIn } from '../lib/format';
import { haptic, openExternal, openInvoice } from '../lib/telegram';
import { usePriceUnit } from '../lib/usePriceUnit';
import { BottomBar, Button, ErrorText, Radio, Row, Section, Segmented, Skeleton } from './ui';

function useTimeLeft(until: string): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  return Math.max(0, Math.round((new Date(until).getTime() - now) / 1000));
}

export function Checkout({ order }: { order: OrderDetail }) {
  const queryClient = useQueryClient();
  const preferCrypto = usePriceUnit() === 'usdt';
  const secondsLeft = useTimeLeft(order.expires_at);
  const methods = useQuery({
    queryKey: ['payment-methods'],
    queryFn: () => api<PaymentMethod[]>('GET', '/payment-methods'),
  });
  const me = useQuery({ queryKey: ['me'], queryFn: () => api<Me>('GET', '/me') });
  const [chosen, setChosen] = useState<string>();
  const [asset, setAsset] = useState('USDT');
  const [invoiceUrl, setInvoiceUrl] = useState<string>();

  const available = methods.data?.filter((method) => method.status === 'available') ?? [];
  const fallback = available.find((method) => method.code === (preferCrypto ? 'crypto' : 'stars')) ?? available[0];
  const method = available.find((item) => item.code === chosen) ?? fallback;
  const currency = method?.assets.includes(asset) ? asset : method?.assets[0];
  const balance = Number(me.data?.balance ?? 0);
  const enoughBalance = balance >= Number(order.amount);

  const refresh = () => queryClient.invalidateQueries({ queryKey: ['order', String(order.id)] });
  const check = useMutation({
    mutationFn: () => api<OrderDetail>('POST', `/orders/${order.id}/check`),
    onSuccess: (fresh) => queryClient.setQueryData(['order', String(order.id)], fresh),
  });
  const pay = useMutation({
    mutationFn: () =>
      api<PayResult>('POST', `/orders/${order.id}/pay`, { method: method?.code, asset: currency ?? null }),
    onSuccess: async (result) => {
      if (result.paid) {
        haptic.success();
        void queryClient.invalidateQueries({ queryKey: ['me'] });
      } else if (result.method === 'stars' && result.pay_url) {
        const status = await openInvoice(result.pay_url);
        if (status === 'paid') haptic.success();
        if (status === 'failed') haptic.error();
      } else if (result.pay_url) {
        setInvoiceUrl(result.pay_url);
        openExternal(result.pay_url);
      }
      await refresh();
    },
    onError: haptic.error,
  });
  const cancel = useMutation({
    mutationFn: () => api<void>('POST', `/orders/${order.id}/cancel`),
    onSettled: refresh,
  });

  const price = (code: string): string => {
    if (code === 'stars') return `${integer(order.price.stars)} ⭐`;
    if (code === 'crypto') {
      const amount = order.price.crypto[asset];
      return amount ? `${amount.replace('.', ',')} ${asset}` : money(order.amount, order.currency);
    }
    if (code === 'sbp') return money(order.price.rub, 'RUB');
    return code === 'ton_connect' ? '' : money(order.amount, order.currency);
  };

  if (methods.isPending) return <Skeleton rows={4} />;
  const clock = `${Math.floor(secondsLeft / 60)}:${String(secondsLeft % 60).padStart(2, '0')}`;

  return (
    <>
      <Section title="Способ оплаты" footer={`Цена закреплена ещё на ${clock}`}>
        {methods.data?.map((item) => {
          const soon = item.status === 'soon';
          const lowBalance = item.code === 'balance' && !enoughBalance;
          return (
            <Row
              key={item.code}
              onClick={() => {
                setChosen(item.code);
                setInvoiceUrl(undefined);
              }}
              disabled={soon || lowBalance}
              pressed={item.code === method?.code}
              icon={<Radio checked={item.code === method?.code} />}
              title={item.title}
              subtitle={
                item.code === 'balance' && me.data
                  ? `Доступно ${money(me.data.balance, me.data.currency)}`
                  : item.subtitle
              }
              end={
                soon ? (
                  <span className="shrink-0 rounded-full bg-fill px-2.5 py-1 text-[13px] font-medium">Скоро</span>
                ) : (
                  <span className="shrink-0 text-[15px] font-medium">{price(item.code)}</span>
                )
              }
            />
          );
        })}
      </Section>

      {method?.code === 'crypto' && method.assets.length > 1 && (
        <Segmented
          label="Криптовалюта"
          value={asset}
          onChange={(value) => {
            setAsset(value);
            setInvoiceUrl(undefined);
          }}
          options={method.assets.map((value) => ({ value, label: value }))}
        />
      )}

      <ErrorText error={methods.error ?? pay.error ?? check.error ?? cancel.error} />
      {check.isSuccess && check.data.status === 'pending_payment' && (
        <p role="status" className="px-4 text-[15px] text-hint">
          Платёж пока не поступил. Обычно это занимает до минуты, страница обновится сама.
        </p>
      )}

      <Button variant="danger" onClick={() => cancel.mutate()} busy={cancel.isPending}>
        Отменить заказ
      </Button>

      <BottomBar>
        {invoiceUrl ? (
          <div className="flex gap-3">
            <Button variant="plain" onClick={() => openExternal(invoiceUrl)}>
              Открыть счёт
            </Button>
            <Button onClick={() => check.mutate()} busy={check.isPending}>
              Я оплатил
            </Button>
          </div>
        ) : (
          <Button onClick={() => pay.mutate()} busy={pay.isPending} disabled={!method || secondsLeft === 0}>
            Оплатить {method ? price(method.code) : priceIn(order.price, 'stars')}
          </Button>
        )}
      </BottomBar>
    </>
  );
}

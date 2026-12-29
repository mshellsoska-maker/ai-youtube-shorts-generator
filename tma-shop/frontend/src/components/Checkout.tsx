import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Landmark, Wallet } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';

import { api, type Me, type OrderDetail, type PaymentMethod, type PayResult } from '../lib/api';
import { money, type Unit } from '../lib/format';
import { haptic, openExternal, openInvoice } from '../lib/telegram';
import { usePriceUnit } from '../lib/usePriceUnit';
import { CoinIcon, Price, StarIcon } from './Price';
import { BottomBar, Button, ErrorText, Skeleton } from './ui';

function useSecondsLeft(until: string): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  return Math.max(0, Math.round((new Date(until).getTime() - now) / 1000));
}

function MethodIcon({ code, asset }: { code: string; asset: string }) {
  const icon: Record<string, ReactNode> = {
    stars: <StarIcon className="size-6" />,
    crypto: <CoinIcon asset={asset} className="size-7" />,
    ton_connect: <CoinIcon asset="TON" className="size-7" />,
    balance: <Wallet className="size-[22px]" />,
    sbp: <Landmark className="size-[22px]" />,
  };
  return (
    <span aria-hidden className="grid size-11 shrink-0 place-items-center rounded-full bg-s3">
      {icon[code] ?? <Wallet className="size-[22px]" />}
    </span>
  );
}

export function Checkout({ order }: { order: OrderDetail }) {
  const queryClient = useQueryClient();
  const preferCrypto = usePriceUnit() === 'usdt';
  const secondsLeft = useSecondsLeft(order.expires_at);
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
  const enoughBalance = Number(me.data?.balance ?? 0) >= Number(order.amount);

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ['orders'] });
    return queryClient.invalidateQueries({ queryKey: ['order', String(order.id)] });
  };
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

  const unitOf = (code: string): Unit =>
    code === 'stars' ? 'stars' : code === 'sbp' ? 'rub' : code === 'crypto' ? asset.toLowerCase() : 'base';
  const choose = (code: string, coin = asset) => {
    haptic.select();
    setChosen(code);
    setAsset(coin);
    setInvoiceUrl(undefined);
  };

  if (methods.isPending) return <Skeleton rows={4} />;
  const unit = unitOf(method?.code ?? 'stars');
  const total = (new Date(order.expires_at).getTime() - new Date(order.created_at).getTime()) / 1000;
  const clock = `${Math.floor(secondsLeft / 60)}:${String(secondsLeft % 60).padStart(2, '0')}`;

  return (
    <>
      <div className="-mt-3 text-center">
        <p
          key={unit}
          className={`flex animate-rise justify-center leading-none font-bold tracking-[-0.05em] ${unit === 'stars' ? 'text-[64px]' : 'text-[46px]'}`}
        >
          <Price price={order.price} unit={unit} />
        </p>
        <div className="mx-auto max-w-[240px] pt-5">
          <div aria-hidden className="h-1 overflow-hidden rounded-full bg-s2">
            <div
              className="h-full origin-left rounded-full bg-ink transition-transform duration-1000 ease-linear"
              style={{ transform: `scaleX(${total > 0 ? Math.min(1, secondsLeft / total) : 0})` }}
            />
          </div>
          <p className="pt-2.5 text-[14px] text-mute tabular-nums">
            {secondsLeft > 0 ? `Цена закреплена ещё на ${clock}` : 'Время на оплату вышло'}
          </p>
        </div>
      </div>

      <section aria-label="Способ оплаты" className="flex flex-col gap-2.5">
        {methods.data?.map((item) => {
          const soon = item.status === 'soon';
          const lowBalance = item.code === 'balance' && !enoughBalance;
          const on = item.code === method?.code;
          return (
            <div
              key={item.code}
              className={`overflow-hidden rounded-[24px] bg-s1 outline-2 -outline-offset-2 transition-[outline-color] ${on ? 'outline-ink' : 'outline-transparent'}`}
            >
              <button
                type="button"
                aria-pressed={on}
                disabled={soon || lowBalance}
                onClick={() => choose(item.code)}
                className="flex min-h-[72px] w-full items-center gap-3.5 rounded-[24px] px-4 py-3 text-left -outline-offset-4! active:bg-s2 disabled:opacity-45 disabled:active:bg-transparent"
              >
                <MethodIcon code={item.code} asset={asset} />
                <span className="min-w-0 flex-1">
                  <span className="block text-[17px] leading-tight font-semibold tracking-[-0.01em]">{item.title}</span>
                  <span className="block pt-1 text-[14px] leading-tight text-mute">
                    {item.code === 'balance' && me.data
                      ? `Доступно ${money(me.data.balance, me.data.currency)}`
                      : item.subtitle}
                  </span>
                </span>
                {soon ? (
                  <span className="shrink-0 rounded-full bg-s3 px-3 py-1.5 text-[13px] font-semibold">Скоро</span>
                ) : on ? (
                  <span className="grid size-6 shrink-0 place-items-center rounded-full bg-ink text-black">
                    <Check aria-hidden className="size-4 animate-pop" strokeWidth={3.2} />
                  </span>
                ) : (
                  <span className="shrink-0 text-[15px] font-semibold">
                    <Price price={order.price} unit={unitOf(item.code)} />
                  </span>
                )}
              </button>
              {on && item.code === 'crypto' && item.assets.length > 1 && (
                <div role="group" aria-label="Криптовалюта" className="flex animate-rise gap-2 px-4 pb-4">
                  {item.assets.map((coin) => (
                    <button
                      key={coin}
                      type="button"
                      aria-pressed={coin === currency}
                      onClick={() => choose('crypto', coin)}
                      className={`press flex h-11 flex-1 items-center justify-center gap-2 rounded-full text-[15px] font-semibold ${coin === currency ? 'bg-ink text-black' : 'bg-s3'}`}
                    >
                      <CoinIcon asset={coin} /> {coin}
                    </button>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </section>

      <ErrorText error={methods.error ?? pay.error ?? check.error ?? cancel.error} />
      {check.isSuccess && check.data.status === 'pending_payment' && (
        <p role="status" className="text-center text-[15px] leading-snug text-balance text-mute">
          Платёж пока не поступил. Обычно это занимает до минуты, страница обновится сама.
        </p>
      )}

      <Button variant="quiet" onClick={() => cancel.mutate()} busy={cancel.isPending} className="-mt-3">
        Отменить заказ
      </Button>

      <BottomBar>
        {invoiceUrl ? (
          <div className="flex gap-2.5">
            <Button variant="plain" onClick={() => openExternal(invoiceUrl)}>
              Открыть счёт
            </Button>
            <Button onClick={() => check.mutate()} busy={check.isPending}>
              Я оплатил
            </Button>
          </div>
        ) : (
          <Button onClick={() => pay.mutate()} busy={pay.isPending} disabled={!method || secondsLeft === 0}>
            <span className="inline-flex items-center gap-1">
              Оплатить <Price price={order.price} unit={unit} />
            </span>
          </Button>
        )}
      </BottomBar>
    </>
  );
}

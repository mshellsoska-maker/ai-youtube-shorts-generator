import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronDown } from 'lucide-react';
import { useState, type FormEvent, type ReactNode, type SelectHTMLAttributes } from 'react';

import {
  Button,
  CopyButton,
  ErrorText,
  LoadError,
  PageTitle,
  Row,
  Section,
  Segmented,
  Skeleton,
} from '../components/ui';
import { Good } from '../goods/Good';
import { splitFlag } from '../goods/flags';
import {
  api,
  type AdminOrder,
  type AdminProduct,
  type AdminVariant,
  type Category,
  type Me,
  type Report,
} from '../lib/api';
import { STATUS, asGood, coins, integer, money, plural } from '../lib/format';
import { haptic } from '../lib/telegram';

const GATEWAYS: Record<string, string> = {
  stars: 'Telegram Stars',
  crypto: 'Криптовалюта',
  balance: 'Баланс',
  sbp: 'СБП',
};
const inputClass =
  'min-h-12 w-full min-w-0 rounded-2xl bg-s2 px-4 outline-2 -outline-offset-2 outline-transparent ' +
  'placeholder:text-mute focus-visible:outline-ink focus-visible:-outline-offset-2';

function Select({ className = '', ...rest }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <span className={`relative block ${className}`}>
      <select {...rest} className={`${inputClass} appearance-none truncate pr-12 text-ink`} />
      <ChevronDown aria-hidden className="pointer-events-none absolute top-3.5 right-4 size-5 text-mute" />
    </span>
  );
}

/** Native disclosure with our own chevron. */
function Summary({ children }: { children: ReactNode }) {
  return (
    <summary className="flex min-h-[60px] list-none items-center gap-3 px-4 py-3 text-[16px] font-medium [&::-webkit-details-marker]:hidden">
      <span className="min-w-0 flex-1">{children}</span>
      <ChevronDown aria-hidden className="size-5 shrink-0 text-mute transition-transform in-open:rotate-180" />
    </summary>
  );
}

function useCurrency(): string {
  return useQuery({ queryKey: ['me'], queryFn: () => api<Me>('GET', '/me') }).data?.currency ?? 'USD';
}

/** A mutation that refreshes the whole panel, the simplest way to keep every figure honest. */
function useAdminAction<T>(action: (value: T) => Promise<unknown>, onDone?: () => void) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: action,
    onSuccess: () => {
      haptic.success();
      onDone?.();
    },
    onError: haptic.error,
    onSettled: () => queryClient.invalidateQueries(),
  });
}

function Stats() {
  const currency = useCurrency();
  const [period, setPeriod] = useState<'day' | 'month'>('day');
  const { data, error } = useQuery({
    queryKey: ['admin', 'stats', period],
    queryFn: () => api<Report>('GET', `/admin/stats?period=${period}`),
    placeholderData: (previous) => previous,
  });
  return (
    <div className="flex flex-col gap-4">
      <Segmented
        label="Период"
        value={period}
        onChange={setPeriod}
        options={[
          { value: 'day', label: 'Сегодня' },
          { value: 'month', label: 'Месяц' },
        ]}
      />
      <ErrorText error={error} />
      {data && (
        <>
          <div className="py-4 text-center">
            <p className="text-[64px] leading-none font-bold tracking-[-0.05em]">{money(data.revenue, currency)}</p>
            <p className="pt-3 text-[16px] text-mute">
              выручка, из неё прибыль <span className="font-semibold text-ink">{money(data.profit, currency)}</span>
              <br />
              {plural(data.orders, 'заказ', 'заказа', 'заказов')}
            </p>
          </div>
          {data.methods.length > 0 && (
            <Section>
              {data.methods.map((row) => (
                <Row
                  key={row.gateway + row.asset}
                  title={GATEWAYS[row.gateway] ?? row.gateway}
                  subtitle={`${plural(row.count, 'заказ', 'заказа', 'заказов')}${row.gateway === 'balance' ? '' : ` · ${row.asset === 'XTR' ? `${integer(Number(row.asset_amount))} Stars` : `${coins(row.asset_amount)} ${row.asset}`}`}`}
                  end={<span className="font-medium">{money(row.amount, currency)}</span>}
                />
              ))}
            </Section>
          )}
        </>
      )}
    </div>
  );
}

function QueueItem({ order }: { order: AdminOrder }) {
  const [text, setText] = useState('');
  const [confirmRefund, setConfirmRefund] = useState(false);
  const path = `/admin/orders/${order.id}`;
  const take = useAdminAction(() => api('POST', `${path}/take`));
  const complete = useAdminAction(() => api('POST', `${path}/complete`, { text }));
  const refund = useAdminAction(() => api('POST', `${path}/refund`));
  return (
    <article className="flex flex-col gap-3 rounded-[24px] bg-s1 p-4">
      <div className="flex items-center gap-3.5">
        <Good good={asGood(order)} className="h-13 w-14 shrink-0" />
        <div className="min-w-0">
          <h3 className="text-[17px] leading-tight font-semibold">{order.product_title}</h3>
          <p className="pt-1 text-[15px] leading-snug text-mute">{splitFlag(order.variant_title).text}</p>
        </div>
      </div>
      <p className="text-[15px] text-mute">
        №{order.id} · {money(order.amount, order.currency)} · {STATUS[order.status].label}
        {order.admin_id ? ' · в работе' : ''}
      </p>
      {Object.entries(order.input_data).map(([key, value]) => (
        <div key={key} className="flex items-center gap-3 rounded-2xl bg-s2 py-1.5 pr-1.5 pl-4">
          <p className="min-w-0 flex-1 text-[16px] font-medium break-all select-all">{value}</p>
          <CopyButton label="данные клиента" value={value} />
        </div>
      ))}
      {order.error && <p className="text-[15px] text-bad [overflow-wrap:anywhere]">{order.error}</p>}
      {!order.admin_id && (
        <Button variant="plain" onClick={() => take.mutate(undefined)} busy={take.isPending}>
          Взять в работу
        </Button>
      )}
      <textarea
        aria-label={`Данные для клиента по заказу ${order.id}`}
        placeholder="Данные для клиента"
        rows={2}
        value={text}
        maxLength={3000}
        onChange={(event) => setText(event.target.value)}
        className={`${inputClass} resize-none py-3`}
      />
      <Button onClick={() => complete.mutate(undefined)} busy={complete.isPending} disabled={!text.trim()}>
        Выполнить и отправить клиенту
      </Button>
      <Button
        variant="danger"
        busy={refund.isPending}
        onClick={() => (confirmRefund ? refund.mutate(undefined) : setConfirmRefund(true))}
      >
        {confirmRefund ? `Точно вернуть ${money(order.amount, order.currency)}?` : 'Вернуть деньги'}
      </Button>
      <ErrorText error={take.error ?? complete.error ?? refund.error} />
    </article>
  );
}

function Queue() {
  const { data, error, refetch } = useQuery({
    queryKey: ['admin', 'queue'],
    queryFn: () => api<AdminOrder[]>('GET', '/admin/orders?queue=true'),
    refetchInterval: 15_000,
  });
  if (error) return <LoadError error={error} retry={() => void refetch()} />;
  if (!data) return <Skeleton rows={3} />;
  return (
    <div className="flex flex-col gap-3">
      {data.length === 0 ? (
        <p className="py-14 text-center text-[17px] text-mute">Все заказы выполнены</p>
      ) : (
        data.map((order) => <QueueItem key={order.id} order={order} />)
      )}
    </div>
  );
}

function Markup() {
  const { data } = useQuery({
    queryKey: ['admin', 'settings'],
    queryFn: () => api<{ markup_percent: string }>('GET', '/admin/settings'),
  });
  const [value, setValue] = useState<string>();
  const save = useAdminAction((percent: string) =>
    api('PUT', '/admin/settings', { markup_percent: percent.replace(',', '.') }),
  );
  const sync = useAdminAction(() => api('POST', '/admin/catalog/sync'));
  return (
    <Section title="Цены" footer="Наценка действует на весь каталог, кроме товаров с собственной наценкой.">
      <form
        className="flex items-center gap-3 p-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (value) save.mutate(value);
        }}
      >
        <label htmlFor="markup" className="text-[16px]">
          Наценка, %
        </label>
        <input
          id="markup"
          inputMode="decimal"
          value={value ?? data?.markup_percent ?? ''}
          onChange={(event) => setValue(event.target.value)}
          className={`${inputClass} flex-1`}
        />
        <Button
          type="submit"
          className="min-h-12! w-auto! shrink-0 text-[15px]!"
          busy={save.isPending}
          disabled={!value}
        >
          Сохранить
        </Button>
      </form>
      <div className="px-4 pb-4">
        <Button variant="plain" onClick={() => sync.mutate(undefined)} busy={sync.isPending}>
          Обновить каталог у поставщиков
        </Button>
        <ErrorText error={save.error ?? sync.error} />
      </div>
    </Section>
  );
}

function VariantEditor({ variant }: { variant: AdminVariant }) {
  const currency = useCurrency();
  const [cost, setCost] = useState(variant.cost);
  const [keys, setKeys] = useState('');
  const patch = useAdminAction((body: object) => api('PATCH', `/admin/variants/${variant.id}`, body));
  const load = useAdminAction(
    () => api('POST', `/admin/variants/${variant.id}/stock`, { keys: keys.split('\n') }),
    () => setKeys(''),
  );
  return (
    <div className="flex flex-col gap-2 border-t border-line px-4 py-3">
      <div className="flex items-baseline justify-between gap-3">
        <p className="min-w-0 text-[16px]">
          {variant.title} <span className="text-mute">{variant.subtitle}</span>
        </p>
        <p className="shrink-0 font-medium">{money(variant.price, currency)}</p>
      </div>
      <div className="flex items-center gap-2">
        <label htmlFor={`cost-${variant.id}`} className="shrink-0 text-[15px] text-mute">
          Закупка
        </label>
        <input
          id={`cost-${variant.id}`}
          inputMode="decimal"
          value={cost}
          onChange={(event) => setCost(event.target.value)}
          onBlur={() => cost !== variant.cost && patch.mutate({ cost: cost.replace(',', '.') })}
          className={inputClass}
        />
        <Button
          variant="plain"
          className="min-h-12! w-auto! shrink-0 bg-s3 text-[15px]!"
          busy={patch.isPending}
          onClick={() => patch.mutate({ is_active: !variant.is_active })}
        >
          {variant.is_active ? 'Скрыть' : 'Показать'}
        </Button>
      </div>
      {!variant.is_available && <p className="text-[14px] text-mute">Поставщик снял с продажи</p>}
      {variant.stock !== null && (
        <>
          <textarea
            aria-label="Ключи, по одному в строке"
            placeholder={`На складе: ${variant.stock}. Вставьте ключи, по одному в строке`}
            rows={2}
            value={keys}
            onChange={(event) => setKeys(event.target.value)}
            className={`${inputClass} resize-none py-3`}
          />
          <Button variant="plain" disabled={!keys.trim()} busy={load.isPending} onClick={() => load.mutate(undefined)}>
            Загрузить ключи
          </Button>
        </>
      )}
      <ErrorText error={patch.error ?? load.error} />
    </div>
  );
}

function Field({
  name,
  label,
  ...rest
}: {
  name: string;
  label: string;
  placeholder?: string;
  required?: boolean;
  pattern?: string;
  inputMode?: 'decimal';
}) {
  return (
    <label className="block text-[15px] text-mute">
      {label}
      <input name={name} {...rest} className={`${inputClass} mt-1 text-ink`} />
    </label>
  );
}

function FormShell({
  title,
  children,
  onSubmit,
}: {
  title: string;
  children: ReactNode;
  onSubmit: (data: Record<string, string>, form: HTMLFormElement) => void;
}) {
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    onSubmit(Object.fromEntries([...new FormData(form)].map(([key, value]) => [key, String(value).trim()])), form);
  };
  return (
    <details className="border-t border-line first:border-t-0">
      <Summary>{title}</Summary>
      <form onSubmit={submit} className="flex flex-col gap-3 px-4 pb-4">
        {children}
      </form>
    </details>
  );
}

function NewVariant({ product }: { product: AdminProduct }) {
  const create = useAdminAction(({ body }: { body: object; form: HTMLFormElement }) =>
    api('POST', `/admin/products/${product.id}/variants`, body),
  );
  return (
    <FormShell
      title="Добавить вариант"
      onSubmit={({ title, subtitle, cost, type, label }, form) => {
        const fields = label ? [{ key: 'account', label, type: 'text', required: true }] : [];
        create.mutate(
          {
            body: { title, subtitle, cost: cost?.replace(',', '.'), fulfillment_type: type, input_fields: fields },
            form,
          },
          { onSuccess: () => form.reset() },
        );
      }}
    >
      <Field name="title" label="Название" placeholder="1 месяц" required />
      <Field name="subtitle" label="Пояснение" placeholder="На ваш аккаунт" />
      <Field name="cost" label="Закупочная цена" inputMode="decimal" required />
      <label className="block text-[15px] text-mute">
        Выдача
        <Select name="type" className="mt-1.5">
          <option value="auto">Автоматически, ключ со склада</option>
          <option value="manual">Вручную, через оператора</option>
        </Select>
      </label>
      <Field name="label" label="Что спросить у клиента" placeholder="Например: логин или ссылка" />
      <Button type="submit" busy={create.isPending}>
        Добавить
      </Button>
      <ErrorText error={create.error} />
    </FormShell>
  );
}

function ProductEditor({ product }: { product: AdminProduct }) {
  const patch = useAdminAction((body: object) => api('PATCH', `/admin/products/${product.id}`, body));
  const [open, setOpen] = useState(false);
  return (
    <details
      className="border-line not-last:border-b"
      onToggle={(event) => event.target === event.currentTarget && setOpen(event.currentTarget.open)}
    >
      <Summary>
        {product.title}
        <span className="text-mute">
          {' '}
          · {plural(product.variants.length, 'вариант', 'варианта', 'вариантов')}
          {product.is_active ? '' : ' · скрыт'}
        </span>
      </Summary>
      {open && (
        <>
          <div className="px-4 pb-3">
            <Button
              variant="plain"
              busy={patch.isPending}
              onClick={() => patch.mutate({ is_active: !product.is_active })}
            >
              {product.is_active ? 'Скрыть товар' : 'Показать товар'}
            </Button>
          </div>
          {product.variants.map((variant) => (
            <VariantEditor key={variant.id} variant={variant} />
          ))}
          <NewVariant product={product} />
        </>
      )}
    </details>
  );
}

function Catalog() {
  const categories = useQuery({ queryKey: ['categories'], queryFn: () => api<Category[]>('GET', '/categories') });
  const [chosen, setChosen] = useState<string>();
  const category = chosen ?? categories.data?.[0]?.slug;
  const products = useQuery({
    queryKey: ['admin', 'products', category],
    queryFn: () => api<AdminProduct[]>('GET', `/admin/products?category=${category}`),
    enabled: category !== undefined,
  });
  const create = useAdminAction((body: object) => api('POST', '/admin/products', body));
  if (!categories.data || !category) return <Skeleton rows={4} />;
  return (
    <div className="flex flex-col gap-4">
      <label className="block text-[15px] text-mute">
        Категория
        <Select value={category} onChange={(event) => setChosen(event.target.value)} className="mt-1.5">
          {categories.data.map((item) => (
            <option key={item.slug} value={item.slug}>
              {item.title}
            </option>
          ))}
        </Select>
      </label>
      {products.error && <ErrorText error={products.error} />}
      {products.isPending ? (
        <Skeleton />
      ) : (
        <Section>
          {products.data?.map((p) => (
            <ProductEditor key={p.id} product={p} />
          ))}
        </Section>
      )}
      <Section>
        <FormShell
          title="Добавить товар"
          onSubmit={(data, form) => create.mutate({ ...data, category }, { onSuccess: () => form.reset() })}
        >
          <Field name="title" label="Название" placeholder="Netflix" required />
          <Field name="slug" label="Адрес латиницей" placeholder="netflix" pattern="[a-z0-9][a-z0-9\-]+" required />
          <Field name="description" label="Описание" />
          <Field name="keywords" label="Слова для поиска" placeholder="нетфликс кино" />
          <Button type="submit" busy={create.isPending}>
            Создать
          </Button>
          <ErrorText error={create.error} />
        </FormShell>
      </Section>
    </div>
  );
}

export function AdminPage() {
  const [tab, setTab] = useState<'queue' | 'stats' | 'catalog'>('queue');
  return (
    <>
      <div className="pt-2">
        <PageTitle>Управление</PageTitle>
      </div>
      <Segmented
        label="Раздел"
        value={tab}
        onChange={setTab}
        options={[
          { value: 'queue', label: 'Очередь' },
          { value: 'stats', label: 'Выручка' },
          { value: 'catalog', label: 'Каталог' },
        ]}
      />
      {tab === 'queue' && <Queue />}
      {tab === 'stats' && <Stats />}
      {tab === 'catalog' && (
        <>
          <Markup />
          <Catalog />
        </>
      )}
    </>
  );
}

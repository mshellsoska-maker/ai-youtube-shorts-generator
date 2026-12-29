import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Clock3, Zap } from 'lucide-react';
import { useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';

import { Price } from '../components/Price';
import { PriceToggle } from '../components/PriceToggle';
import { Stage } from '../components/Stage';
import { BottomBar, Button, ErrorText, LoadError, Notice, Skeleton } from '../components/ui';
import { Variants } from '../components/Variants';
import { kindOf } from '../goods/Good';
import { api, type InputField, type OrderDetail, type ProductDetail, type ProductSummary } from '../lib/api';
import { haptic } from '../lib/telegram';
import { usePriceUnit } from '../lib/usePriceUnit';

function isValid(field: InputField, value: string): boolean {
  if (!value) return !field.required;
  if (!field.pattern) return true;
  try {
    return new RegExp(`^(?:${field.pattern})$`, 'u').test(value);
  } catch {
    return true; // a Python-only pattern: the server checks it
  }
}

export function ProductPage() {
  const { slug = '' } = useParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const unit = usePriceUnit();
  const [selectedId, setSelectedId] = useState<number>();
  const [input, setInput] = useState<Record<string, string>>({});
  const [showErrors, setShowErrors] = useState(false);

  const product = useQuery({
    queryKey: ['product', slug],
    queryFn: () => api<ProductDetail>('GET', `/products/${encodeURIComponent(slug)}`),
  });
  // The lists already know the name and the look: draw the thing at once, the options follow.
  const known = queryClient
    .getQueriesData<ProductSummary[]>({ queryKey: ['products'] })
    .flatMap(([, list]) => list ?? [])
    .find((item) => item.slug === slug);
  const good = product.data ?? known;
  const variants = product.data?.variants ?? [];
  const variant = variants.find((item) => item.id === selectedId) ?? variants.find((item) => item.in_stock);

  const create = useMutation({
    mutationFn: (variantId: number) => {
      const values = Object.fromEntries(Object.entries(input).map(([key, value]) => [key, value.trim()]));
      return api<OrderDetail>('POST', '/orders', { variant_id: variantId, input: values });
    },
    onSuccess: (order) => {
      queryClient.setQueryData(['order', String(order.id)], order);
      void queryClient.invalidateQueries({ queryKey: ['orders'] });
      navigate(`/orders/${order.id}`, { viewTransition: true });
    },
    onError: haptic.error,
  });

  if (product.error) return <LoadError error={product.error} retry={() => void product.refetch()} />;
  if (!good) return <Skeleton rows={6} />;
  if (product.data && variants.length === 0)
    return <Notice title="Нет в продаже" text="Этот товар временно недоступен." />;

  const kind = kindOf(good);
  const fields = variant?.input_fields ?? [];
  const buy = () => {
    if (!variant) return;
    const wrong = fields.find((field) => !isValid(field, (input[field.key] ?? '').trim()));
    if (wrong) {
      setShowErrors(true);
      haptic.error();
      document.getElementById(`field-${wrong.key}`)?.focus();
      return;
    }
    create.mutate(variant.id);
  };

  return (
    <>
      <Stage good={good} label={kind === 'sim' || kind === 'card' ? variant?.title : undefined} />

      <header className="-mt-1 text-center">
        <h1 className="text-[30px] leading-[1.1] font-bold tracking-[-0.03em] text-balance">{good.title}</h1>
        <p className="mx-auto min-h-[3.2em] max-w-[340px] pt-2 text-[16px] leading-snug text-pretty text-mute">
          {product.data?.description}
        </p>
        {variant && (
          <p className="inline-flex items-center gap-1.5 pt-2.5 text-[15px] font-semibold">
            {variant.fulfillment_type === 'auto' ? (
              <>
                <Zap aria-hidden className="size-4 fill-star text-star" /> Придёт сразу после оплаты
              </>
            ) : (
              <>
                <Clock3 aria-hidden className="size-4 text-mute" strokeWidth={2.4} /> Оператор выполнит за 5–60 минут
              </>
            )}
          </p>
        )}
      </header>

      {product.isPending ? (
        <Skeleton rows={3} />
      ) : (
        <section>
          <div className="flex items-center justify-between gap-3 pb-3.5">
            <h2 className="text-[20px] font-semibold tracking-[-0.015em]">
              {kind === 'sim' ? 'Сколько интернета' : kind === 'card' ? 'Номинал' : kind === 'sms' ? 'Страна' : 'Тариф'}
            </h2>
            <PriceToggle />
          </div>
          <Variants good={good} variants={variants} selected={variant?.id} onSelect={setSelectedId} />
        </section>
      )}

      {fields.map((field) => {
        const value = input[field.key] ?? '';
        const invalid = showErrors && !isValid(field, value.trim());
        return (
          <div key={field.key} className="animate-rise">
            <label htmlFor={`field-${field.key}`} className="block pb-3 text-[20px] font-semibold tracking-[-0.015em]">
              {field.label}
            </label>
            <input
              id={`field-${field.key}`}
              type={field.type}
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              maxLength={256}
              value={value}
              placeholder={field.placeholder}
              aria-invalid={invalid}
              aria-describedby={`hint-${field.key}`}
              onChange={(event) => setInput({ ...input, [field.key]: event.target.value })}
              className={`h-[60px] w-full scroll-mb-40 rounded-[20px] bg-s1 px-5 text-[17px] font-medium outline-2 -outline-offset-2 placeholder:font-normal placeholder:text-mute focus-visible:outline-offset-[-2px] ${invalid ? 'outline-bad' : 'outline-transparent focus-visible:outline-ink'}`}
            />
            <p
              id={`hint-${field.key}`}
              className={`px-1 pt-2.5 text-[14px] leading-snug ${invalid ? 'text-bad' : 'text-mute'}`}
            >
              {invalid ? 'Проверьте это поле: без него не сможем выполнить заказ.' : field.hint}
            </p>
          </div>
        );
      })}

      {kind === 'sim' && (
        <p className="text-[14px] leading-snug text-pretty text-mute">
          Наберите на телефоне <span className="font-semibold text-ink">*#06#</span>. Если на экране есть строка EID,
          телефон поддерживает eSIM.
        </p>
      )}

      <ErrorText error={create.error} />
      <BottomBar>
        <Button onClick={buy} busy={create.isPending} disabled={!variant}>
          {variant ? (
            <span className="inline-flex items-center gap-1">
              Купить за <Price price={variant.price} unit={unit} />
            </span>
          ) : product.isPending ? (
            'Загружаем'
          ) : (
            'Нет в наличии'
          )}
        </Button>
      </BottomBar>
    </>
  );
}

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';

import { PriceToggle } from '../components/PriceToggle';
import {
  BottomBar,
  Button,
  ErrorText,
  LoadError,
  Notice,
  ProductIcon,
  Radio,
  Row,
  Section,
  Skeleton,
} from '../components/ui';
import { api, type InputField, type OrderDetail, type ProductDetail } from '../lib/api';
import { priceIn } from '../lib/format';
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
      navigate(`/orders/${order.id}`);
    },
    onError: haptic.error,
  });

  if (product.error) return <LoadError error={product.error} retry={() => void product.refetch()} />;
  if (product.isPending) return <Skeleton rows={6} />;
  if (variants.length === 0) return <Notice title="Нет в продаже" text="Этот товар временно недоступен." />;

  const fields = variant?.input_fields ?? [];
  const buy = () => {
    if (!variant) return;
    if (fields.some((field) => !isValid(field, (input[field.key] ?? '').trim()))) {
      setShowErrors(true);
      haptic.error();
      return;
    }
    create.mutate(variant.id);
  };

  return (
    <>
      <header className="flex items-center gap-4 px-1">
        <ProductIcon {...product.data} large />
        <h1 className="min-w-0 text-[26px] leading-tight font-bold">{product.data.title}</h1>
      </header>
      <p className="px-1 text-[16px] leading-relaxed">{product.data.description}</p>

      <PriceToggle />

      <Section title="Выберите вариант">
        {variants.map((item) => (
          <Row
            key={item.id}
            onClick={() => setSelectedId(item.id)}
            pressed={item.id === variant?.id}
            disabled={!item.in_stock}
            icon={<Radio checked={item.id === variant?.id} />}
            title={item.title}
            subtitle={item.in_stock ? item.subtitle : 'Закончился'}
            end={<span className="shrink-0 text-[16px] font-medium">{priceIn(item.price, unit)}</span>}
          />
        ))}
      </Section>

      {fields.map((field) => {
        const value = input[field.key] ?? '';
        const invalid = showErrors && !isValid(field, value.trim());
        return (
          <div key={field.key}>
            <label htmlFor={`field-${field.key}`} className="block px-4 pb-2 text-[15px] font-semibold text-hint">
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
              className={`min-h-[52px] w-full rounded-2xl border bg-card px-4 placeholder:text-hint ${invalid ? 'border-danger' : 'border-transparent'}`}
            />
            <p
              id={`hint-${field.key}`}
              className={`px-4 pt-2 text-[14px] leading-snug ${invalid ? 'text-danger' : 'text-hint'}`}
            >
              {invalid ? 'Проверьте это поле: без него не сможем выполнить заказ.' : field.hint}
            </p>
          </div>
        );
      })}

      <ErrorText error={create.error} />
      <BottomBar>
        <Button onClick={buy} busy={create.isPending} disabled={!variant}>
          {variant ? `Купить за ${priceIn(variant.price, unit)}` : 'Нет в наличии'}
        </Button>
      </BottomBar>
    </>
  );
}

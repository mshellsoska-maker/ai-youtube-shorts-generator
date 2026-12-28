import { Zap } from 'lucide-react';

import type { ProductSummary } from '../lib/api';
import { priceIn } from '../lib/format';
import { usePriceUnit } from '../lib/usePriceUnit';
import { ProductIcon, Row, Section } from './ui';

export function ProductList({ products, title }: { products: ProductSummary[]; title?: string }) {
  const unit = usePriceUnit();
  return (
    <Section title={title}>
      {products.map((product) => (
        <Row
          key={product.slug}
          to={`/product/${product.slug}`}
          icon={<ProductIcon {...product} />}
          title={product.title}
          subtitle={
            product.instant ? (
              <span className="inline-flex items-center gap-1">
                <Zap aria-hidden className="size-3.5 max-[359px]:hidden" /> Моментально
              </span>
            ) : (
              'Оператор, 5–60 минут'
            )
          }
          end={<span className="shrink-0 text-[15px] text-hint">от {priceIn(product.price_from, unit)}</span>}
        />
      ))}
    </Section>
  );
}

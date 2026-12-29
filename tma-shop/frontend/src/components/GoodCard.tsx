import { Link, useViewTransitionState } from 'react-router-dom';

import { Good } from '../goods/Good';
import type { ProductSummary } from '../lib/api';
import { haptic } from '../lib/telegram';
import { usePriceUnit } from '../lib/usePriceUnit';
import { useNewYear } from '../season/season';
import { Price } from './Price';
import { rowClass } from './ui';

/** The shape already says «eSIM» or «SMS», so the card only keeps the name. */
export const shortTitle = (title: string): string => title.replace(/^eSIM /, '').replace(/, SMS-код$/, '');

function useFlight(product: ProductSummary) {
  const to = `/product/${product.slug}`;
  return { to, style: useViewTransitionState(to) ? { viewTransitionName: 'good' } : undefined };
}

export function GoodCard({ product, className = '' }: { product: ProductSummary; className?: string }) {
  const { to, style } = useFlight(product);
  const newYear = useNewYear();
  return (
    <Link to={to} viewTransition onClick={haptic.tap} className={`press block ${className}`}>
      <span className="block" style={style}>
        <Good good={product} snow={newYear !== null} className="block w-full" />
      </span>
      <span className="block pt-3 text-[15px] leading-tight font-semibold tracking-[-0.01em]">
        {shortTitle(product.title)}
      </span>
      <span className="block pt-1 text-[14px] leading-tight text-mute">
        <Price price={product.price_from} unit={usePriceUnit()} from />
      </span>
    </Link>
  );
}

export function GoodRow({ product }: { product: ProductSummary }) {
  const { to, style } = useFlight(product);
  return (
    <Link to={to} viewTransition onClick={haptic.tap} className={`${rowClass} transition-colors active:bg-s2`}>
      <span style={style}>
        <Good good={product} className="h-12 w-13" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-[16px] leading-snug font-medium">{product.title}</span>
        <span className="block text-[14px] text-mute">{product.instant ? 'Придёт сразу' : 'Через оператора'}</span>
      </span>
      <span className="shrink-0 text-[15px] font-medium">
        <Price price={product.price_from} unit={usePriceUnit()} from />
      </span>
    </Link>
  );
}

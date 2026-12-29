import { Link, useViewTransitionState } from 'react-router-dom';

import { Good } from '../goods/Good';
import { splitFlag } from '../goods/flags';
import type { Order } from '../lib/api';
import { asGood, money, shortDate, STATUS } from '../lib/format';
import { haptic } from '../lib/telegram';
import { rowClass } from './ui';

export function OrderRow({ order }: { order: Order }) {
  const to = `/orders/${order.id}`;
  const flying = useViewTransitionState(to);
  const good = asGood(order);
  const variant = splitFlag(order.variant_title).text;
  const waits = order.status === 'pending_payment';
  return (
    <Link to={to} viewTransition onClick={haptic.tap} className={`${rowClass} transition-colors active:bg-s2`}>
      <span style={flying ? { viewTransitionName: 'good' } : undefined}>
        <Good good={good} className="h-12 w-13" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-[16px] leading-snug font-medium">{order.product_title}</span>
        <span className="block pt-0.5 text-[14px] leading-snug text-mute">
          {variant} ·{' '}
          {order.status === 'completed' ? (
            shortDate(order.created_at)
          ) : (
            <span className={STATUS[order.status].tone}>{STATUS[order.status].label}</span>
          )}
        </span>
      </span>
      {waits ? (
        <span className="shrink-0 rounded-full bg-ink px-3.5 py-2 text-[14px] font-semibold text-black">Оплатить</span>
      ) : (
        <span className="shrink-0 text-[15px] font-medium">{money(order.amount, order.currency)}</span>
      )}
    </Link>
  );
}

import type { Order, OrderStatus, Price } from './api';

/** «$24», but «$24,50»: a round sum does not need its zeros. */
export function money(amount: string, currency: string): string {
  const number = Number(amount);
  const digits = Number.isInteger(number) ? 0 : 2;
  const value = new Intl.NumberFormat('ru-RU', { minimumFractionDigits: digits, maximumFractionDigits: 2 }).format(
    number,
  );
  if (currency !== 'USD') return `${value} ₽`;
  return value.startsWith('-') ? `-$${value.slice(1)}` : `$${value}`;
}

export const integer = (value: number): string => new Intl.NumberFormat('ru-RU').format(value);

/** «1.50000000» -> «1,50», «24.00» -> «24». Keeps every significant digit: the customer pays exactly this. */
export function coins(value: string): string {
  const [whole, fraction = ''] = value.split('.');
  const digits = fraction.replace(/0+$/, '');
  return digits ? `${whole},${digits.padEnd(2, '0')}` : `${whole}`;
}

export type PriceUnit = 'stars' | 'usdt';

/** Everything a customer can see a price in. */
export type Unit = 'stars' | 'rub' | 'base' | (string & {});

/** The number and, unless it is Stars, its currency. Falls back to the base currency when a rate is missing. */
export function amountIn(price: Price, unit: Unit): string {
  if (unit === 'stars') return integer(price.stars);
  if (unit === 'rub') return money(price.rub, 'RUB');
  const crypto = price.crypto[unit.toUpperCase()];
  return crypto ? `${coins(crypto)} ${unit.toUpperCase()}` : money(price.amount, price.currency);
}

export const STATUS: Record<OrderStatus, { label: string; tone: string }> = {
  pending_payment: { label: 'Ждёт оплаты', tone: 'text-star' },
  paid: { label: 'Оплачен', tone: 'text-ink' },
  processing: { label: 'Выполняется', tone: 'text-ink' },
  completed: { label: 'Выполнен', tone: 'text-mute' },
  refunded: { label: 'Деньги вернулись', tone: 'text-mute' },
  cancelled: { label: 'Отменён', tone: 'text-mute' },
};
export const LIVE: OrderStatus[] = ['pending_payment', 'paid', 'processing'];

export const asGood = (order: Order) => ({
  slug: order.product_slug,
  category: order.category,
  title: order.product_title,
  icon: order.icon,
  color: order.color,
});

export const date = (iso: string): string =>
  new Date(iso).toLocaleString('ru-RU', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });

/** The same moment for lists, where every letter counts: «29 дек., 18:09». */
export const shortDate = (iso: string): string =>
  new Date(iso).toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

export function plural(n: number, one: string, few: string, many: string): string {
  const form = new Intl.PluralRules('ru-RU').select(n);
  return `${integer(n)} ${form === 'one' ? one : form === 'few' ? few : many}`;
}

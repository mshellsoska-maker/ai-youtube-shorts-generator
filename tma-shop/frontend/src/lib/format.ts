import type { OrderStatus, Price } from './api';

export function money(amount: string, currency: string): string {
  const value = new Intl.NumberFormat('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(
    Number(amount),
  );
  if (currency !== 'USD') return `${value} ₽`;
  return value.startsWith('-') ? `-$${value.slice(1)}` : `$${value}`;
}

export const integer = (value: number): string => new Intl.NumberFormat('ru-RU').format(value);

export type PriceUnit = 'stars' | 'usdt';

/** USDT can be missing while the rates are unavailable; the base currency always exists. */
export function priceIn(price: Price, unit: PriceUnit): string {
  if (unit === 'stars') return `${integer(price.stars)} ⭐`;
  return price.crypto.USDT ? `${price.crypto.USDT.replace('.', ',')} USDT` : money(price.amount, price.currency);
}

export const STATUS: Record<OrderStatus, { label: string; tone: string }> = {
  pending_payment: { label: 'Ожидает оплаты', tone: 'text-accent' },
  paid: { label: 'Оплачен', tone: 'text-accent' },
  processing: { label: 'Выполняется', tone: 'text-accent' },
  completed: { label: 'Выполнен', tone: 'text-hint' },
  refunded: { label: 'Возврат', tone: 'text-hint' },
  cancelled: { label: 'Отменён', tone: 'text-hint' },
};

export const date = (iso: string): string =>
  new Date(iso).toLocaleString('ru-RU', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });

export function plural(n: number, one: string, few: string, many: string): string {
  const form = new Intl.PluralRules('ru-RU').select(n);
  return `${integer(n)} ${form === 'one' ? one : form === 'few' ? few : many}`;
}

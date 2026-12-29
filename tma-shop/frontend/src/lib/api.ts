import { rawInitData } from './telegram';

export type OrderStatus = 'pending_payment' | 'paid' | 'processing' | 'completed' | 'refunded' | 'cancelled';
export type FulfillmentType = 'auto' | 'manual';

export interface Price {
  amount: string;
  currency: 'USD' | 'RUB';
  stars: number;
  rub: string;
  crypto: Record<string, string>;
}
export interface Category {
  slug: string;
  title: string;
  subtitle: string;
}
export interface ProductSummary {
  slug: string;
  category: string;
  title: string;
  icon: string;
  color: string;
  price_from: Price;
  instant: boolean;
}
export interface InputField {
  key: string;
  label: string;
  placeholder: string;
  hint: string;
  type: 'text' | 'email' | 'url';
  required: boolean;
  pattern: string | null;
}
export interface Variant {
  id: number;
  title: string;
  subtitle: string;
  fulfillment_type: FulfillmentType;
  in_stock: boolean;
  attributes: { gb?: number; days?: number; months?: number };
  input_fields: InputField[];
  price: Price;
}
export interface ProductDetail {
  slug: string;
  category: string;
  title: string;
  description: string;
  icon: string;
  color: string;
  variants: Variant[];
}
export interface PaymentMethod {
  code: string;
  title: string;
  subtitle: string;
  status: 'available' | 'soon';
  assets: string[];
}
export interface Order {
  id: number;
  status: OrderStatus;
  product_title: string;
  variant_title: string;
  /** Empty for orders whose product was deleted before the shop started to remember it. */
  product_slug: string;
  category: string;
  icon: string;
  color: string;
  fulfillment_type: FulfillmentType;
  amount: string;
  currency: 'USD' | 'RUB';
  payment_method: string | null;
  created_at: string;
  expires_at: string;
}
export interface OrderDetail extends Order {
  price: Price;
  input_data: Record<string, string>;
  refunded_to: 'original' | 'balance' | null;
  delivery: { fields: { label: string; value: string }[]; qr: string | null; note: string | null } | null;
}
export interface PayResult {
  payment_id: string;
  method: string;
  pay_url: string | null;
  paid: boolean;
}
export interface Me {
  id: number;
  first_name: string;
  balance: string;
  currency: 'USD' | 'RUB';
  is_admin: boolean;
  referral_link: string;
  referral_percent: string;
  invited: number;
  earned: string;
  support_contact: string;
}
export interface Report {
  revenue: string;
  profit: string;
  orders: number;
  methods: { gateway: string; asset: string; count: number; amount: string; asset_amount: string }[];
}
export interface AdminOrder extends Order {
  user_id: number;
  input_data: Record<string, string>;
  needs_admin: boolean;
  admin_id: number | null;
  error: string | null;
}
export interface AdminVariant {
  id: number;
  provider: string;
  title: string;
  subtitle: string;
  cost: string;
  price: string;
  fulfillment_type: FulfillmentType;
  is_active: boolean;
  is_available: boolean;
  stock: number | null;
}
export interface AdminProduct {
  id: number;
  category: string;
  slug: string;
  title: string;
  is_active: boolean;
  variants: AdminVariant[];
}

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
  ) {
    super(message);
  }
}

export async function api<T>(method: 'GET' | 'POST' | 'PUT' | 'PATCH', path: string, body?: unknown): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api${path}`, {
      method,
      headers: {
        Authorization: `tma ${rawInitData()}`,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError('Нет связи с сервером. Проверьте интернет и попробуйте снова.', 0);
  }
  if (response.status === 204) return undefined as T;
  const data: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const error = data as { detail?: unknown; code?: string } | null;
    const message =
      typeof error?.detail === 'string' ? error.detail : 'Не получилось выполнить запрос. Попробуйте снова.';
    throw new ApiError(message, response.status, error?.code);
  }
  return data as T;
}
